#include "link_client.h"

#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "mqtt_client.h"

#include "device_config.h"
#include "../../common/server_address.h"

static const char *TAG = "DeviceSDK";

static esp_mqtt_client_handle_t s_client = NULL;
static esp_timer_handle_t s_retry_timer = NULL;
static bool s_running = false;

// "{project}/{device}" is the client id and the user name of this board. The
// client copies them; the topics must stay in memory.
static char s_topic_up[96];
static char s_topic_down[96];

static void retry(void *arg) {
    (void)arg;
    esp_mqtt_client_reconnect(s_client);
}

static void on_event(void *arg, esp_event_base_t base, int32_t event_id, void *event_data) {
    (void)arg;
    (void)base;
    const esp_mqtt_event_t *event = (const esp_mqtt_event_t *)event_data;
    switch (event_id) {
        case MQTT_EVENT_BEFORE_CONNECT:
            ws_link_on_before_connect();
            break;
        case MQTT_EVENT_CONNECTED:
            // Ready only after the subscription: the server answers the
            // handshake at once.
            if (esp_mqtt_client_subscribe_single(s_client, s_topic_down, 0) < 0) {
                ESP_LOGE(TAG, "MQTT subscribe failed");
                esp_mqtt_client_disconnect(s_client);
            }
            break;
        case MQTT_EVENT_SUBSCRIBED:
            if (event->error_handle &&
                event->error_handle->error_type == MQTT_ERROR_TYPE_SUBSCRIBE_FAILED) {
                ESP_LOGE(TAG, "The server refused the MQTT subscription");
                esp_mqtt_client_disconnect(s_client);
                break;
            }
            ws_link_on_connected();
            break;
        case MQTT_EVENT_DISCONNECTED:
            ws_link_on_down("disconnected", WS_LINK_EV_DISCONNECTED);
            break;
        case MQTT_EVENT_DATA: {
            // One event for each buffer of a long message, like a WebSocket
            // frame that arrives in parts.
            ws_rx_chunk_t chunk = {
                .data = event->data,
                .len = (size_t)event->data_len,
                .offset = (size_t)event->current_data_offset,
                .total = (size_t)event->total_data_len,
                .opcode = WS_RX_OPCODE_TEXT,
                .fin = true,
            };
            ws_link_on_chunk(&chunk);
            break;
        }
        case MQTT_EVENT_ERROR: {
            const esp_mqtt_error_codes_t *error = event->error_handle;
            if (error->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
                ESP_LOGW(TAG, "The MQTT broker refused the login (code %d)",
                         (int)error->connect_return_code);
                if (error->connect_return_code == MQTT_CONNECTION_REFUSE_NOT_AUTHORIZED ||
                    error->connect_return_code == MQTT_CONNECTION_REFUSE_BAD_USERNAME) {
                    ws_link_on_auth_refused();
                }
            } else {
                ws_link_on_error(error->esp_transport_sock_errno, error->esp_tls_last_esp_err);
            }
            break;
        }
        default:
            break;
    }
}

static bool init(bool use_tls, const char *ca_pem, size_t ca_pem_len) {
    char host[64];
    if (!server_host_of(device_config.api_host, host, sizeof(host))) return false;
    char identity[72];
    snprintf(identity, sizeof(identity), "%s/%s", device_config.project_id,
             device_config.device_id);
    snprintf(s_topic_up, sizeof(s_topic_up), "devicesdk/%s/up", identity);
    snprintf(s_topic_down, sizeof(s_topic_down), "devicesdk/%s/down", identity);
    ESP_LOGI(TAG, "connecting to %s://%s:%u as %s", use_tls ? "mqtts" : "mqtt", host,
             (unsigned)device_config.mqtt_port, identity);

    const esp_mqtt_client_config_t config = {
        .broker.address.hostname = host,
        .broker.address.port = device_config.mqtt_port,
        .broker.address.transport = use_tls ? MQTT_TRANSPORT_OVER_SSL : MQTT_TRANSPORT_OVER_TCP,
        .broker.verification.certificate = use_tls ? ca_pem : NULL,
        .broker.verification.certificate_len = use_tls ? ca_pem_len + 1 : 0,
        .credentials.client_id = identity,
        .credentials.username = identity,
        .credentials.authentication.password = device_config.api_token,
        // The client pings after half of this time, and the server gives up
        // after 60 s without a word, as with the WebSocket.
        .session.keepalive = 40,
        // ws_link.c has the backoff.
        .network.disable_auto_reconnect = true,
        .network.tcp_keep_alive_cfg = {.keep_alive_enable = true,
                                       .keep_alive_idle = 15,
                                       .keep_alive_interval = 15,
                                       .keep_alive_count = 3},
        // This task runs ws_link_on_chunk, like the one of the WebSocket.
        .task.stack_size = 8 * 1024,
        .buffer.size = 2048,
    };
    s_client = esp_mqtt_client_init(&config);
    if (!s_client) return false;
    const esp_timer_create_args_t timer = {.callback = retry, .name = "mqtt_retry"};
    return esp_timer_create(&timer, &s_retry_timer) == ESP_OK &&
           esp_mqtt_client_register_event(s_client, MQTT_EVENT_ANY, on_event, NULL) == ESP_OK;
}

static esp_err_t start(void) {
    esp_err_t err = esp_mqtt_client_start(s_client);
    if (err == ESP_OK) s_running = true;
    return err;
}

static esp_err_t stop(void) {
    esp_err_t err = esp_mqtt_client_stop(s_client);
    // On a broken connection the client cannot say goodbye, and then it does
    // not stop. Let it drop the connection first.
    for (int i = 0; i < 10 && err != ESP_OK && s_running; i++) {
        esp_mqtt_client_disconnect(s_client);
        vTaskDelay(pdMS_TO_TICKS(100));
        err = esp_mqtt_client_stop(s_client);
    }
    s_running = false;
    // The client can lose its connection while it stops, which starts the timer.
    esp_timer_stop(s_retry_timer);
    return err;
}

static int send_text(const char *text, uint32_t timeout_ms) {
    (void)timeout_ms;  // The client has one network timeout: 10 s.
    return esp_mqtt_client_publish(s_client, s_topic_up, text, 0, 0, 0);
}

static void retry_in(uint32_t delay_ms) {
    esp_timer_stop(s_retry_timer);
    esp_timer_start_once(s_retry_timer, (uint64_t)delay_ms * 1000);
}

const link_client_t link_client_mqtt = {init, start, stop, send_text, retry_in};
