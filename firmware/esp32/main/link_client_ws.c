#include "link_client.h"

#include <stdio.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "esp_log.h"
#include "esp_transport_ssl.h"
#include "esp_transport_tcp.h"
#include "esp_transport_ws.h"
#include "esp_websocket_client.h"
#include "lwip/sockets.h"

#include "device_config.h"

static const char *TAG = "DeviceSDK";

static esp_websocket_client_handle_t s_client = NULL;
static esp_transport_handle_t s_transport = NULL;

// The library sends the header of a message and its text in two packets. TCP
// would keep the second one until the server confirms the first, which takes
// about 50 ms.
static void send_without_delay(void) {
    const int on = 1;
    int sock = esp_transport_get_socket(s_transport);
    if (sock < 0 || setsockopt(sock, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on)) != 0) {
        ESP_LOGW(TAG, "Could not set TCP_NODELAY");
    }
}

static void on_event(void *arg, esp_event_base_t base, int32_t event_id, void *event_data) {
    (void)arg;
    (void)base;
    const esp_websocket_event_data_t *data = (const esp_websocket_event_data_t *)event_data;
    switch (event_id) {
        case WEBSOCKET_EVENT_BEFORE_CONNECT:
            ws_link_on_before_connect();
            break;
        case WEBSOCKET_EVENT_CONNECTED:
            esp_websocket_client_set_reconnect_timeout(s_client, 1000);
            send_without_delay();
            ws_link_on_connected();
            break;
        case WEBSOCKET_EVENT_DISCONNECTED:
            ws_link_on_down("disconnected", WS_LINK_EV_DISCONNECTED);
            break;
        case WEBSOCKET_EVENT_CLOSED:
            // With enable_close_reconnect the library reports a clean
            // server-initiated close (restart, logout, token rotation) as
            // CLOSED and reconnects itself. Without treating CLOSED as a
            // disconnect, the device never came back. Order: CLOSED then, only
            // if reconnect is disabled, FINISH.
            ws_link_on_down("closed", WS_LINK_EV_CLOSED);
            break;
        case WEBSOCKET_EVENT_FINISH:
            ws_link_on_finish();
            break;
        case WEBSOCKET_EVENT_DATA: {
            ws_rx_chunk_t chunk = {
                .data = data->data_ptr,
                .len = (size_t)(data->data_len > 0 ? data->data_len : 0),
                .offset = (size_t)(data->payload_offset > 0 ? data->payload_offset : 0),
                .total = (size_t)(data->payload_len > 0 ? data->payload_len : 0),
                .opcode = (uint8_t)(data->op_code & 0x0f),
                .fin = data->fin,
            };
            ws_link_on_chunk(&chunk);
            break;
        }
        case WEBSOCKET_EVENT_ERROR:
            // The server answers the upgrade request with HTTP 401 when the
            // API token is invalid or the device was revoked.
            if (data->error_handle.esp_ws_handshake_status_code == 401) {
                ws_link_on_auth_refused();
            }
            ws_link_on_error(data->error_handle.esp_transport_sock_errno,
                             data->error_handle.esp_tls_last_esp_err);
            break;
    }
}

/** The connection below the client. Only our own one gives access to its socket. */
static esp_transport_handle_t create_transport(bool use_tls, const char *ca_pem,
                                               size_t ca_pem_len, const char *path,
                                               const char *auth_header) {
    // A second, lower-layer check of the connection; see ping_interval_sec.
    // The transport keeps the pointer.
    static esp_transport_keep_alive_t keep_alive = {
        .keep_alive_enable = true,
        .keep_alive_idle = 15,
        .keep_alive_interval = 15,
        .keep_alive_count = 3,
    };
    esp_transport_handle_t tcp = use_tls ? esp_transport_ssl_init() : esp_transport_tcp_init();
    if (!tcp) return NULL;
    if (use_tls) {
        esp_transport_ssl_set_cert_data_der(tcp, ca_pem, (int)ca_pem_len + 1);
        esp_transport_ssl_set_keep_alive(tcp, &keep_alive);
    } else {
        esp_transport_tcp_set_keep_alive(tcp, &keep_alive);
    }
    esp_transport_handle_t ws = esp_transport_ws_init(tcp);
    if (!ws) return NULL;
    esp_transport_set_default_port(ws, use_tls ? 443 : 80);
    const esp_transport_ws_config_t config = {
        .ws_path = path,
        .headers = auth_header,
        .propagate_control_frames = true,
    };
    return esp_transport_ws_set_config(ws, &config) == ESP_OK ? ws : NULL;
}

static bool init(bool use_tls, const char *ca_pem, size_t ca_pem_len) {
    char path[200];
    snprintf(path, sizeof(path), "/v1/projects/%s/devices/%s/connect/websocket",
             device_config.project_id, device_config.device_id);
    char uri[320];
    snprintf(uri, sizeof(uri), "%s://%s%s", use_tls ? "wss" : "ws", device_config.api_host, path);
    char auth_header[128];
    snprintf(auth_header, sizeof(auth_header), "Authorization: Bearer %s\r\n",
             device_config.api_token);
    ESP_LOGI(TAG, "connecting to %s", uri);

    s_transport = create_transport(use_tls, ca_pem, ca_pem_len, path, auth_header);
    if (!s_transport) return false;

    esp_websocket_client_config_t config = {
        .uri = uri,
        .ext_transport = s_transport,
        // Incoming server frames can exceed the 1024-byte default
        // (display_update framebuffers, script env blobs, etc.).
        .buffer_size = 2048,
        // This task runs ws_link_on_chunk, including cJSON and the command
        // parser. Keep large buffers out of that path.
        .task_stack = 8 * 1024,
        // Dead-socket detection. A half-open TCP drop (home-router/NAT idle
        // timeout, ~15 min) otherwise goes unnoticed: the app-level
        // {"type":"ping"} text frame is fire-and-forget (the server never
        // replies to it), so the client keeps believing it is connected, never
        // reconnects, and the server's connection-gated cron alarm stays
        // cancelled forever (see repo TROUBLESHOOT.md, "Per-device cron stops
        // firing after ~15 min"). A missing PONG within pingpong_timeout_sec
        // proves the path is dead and triggers the auto-reconnect. The steady
        // PING traffic also keeps NAT mappings warm.
        .ping_interval_sec = 20,
        .pingpong_timeout_sec = 10,
        // Without this, a clean server close (restart, logout, token rotation)
        // stops the client task for good: 1.6.0 dispatches CLOSED + FINISH and
        // never reconnects. With it, CLOSED is just another link-down.
        .enable_close_reconnect = true,
    };
    s_client = esp_websocket_client_init(&config);
    if (!s_client) return false;
    return esp_websocket_register_events(s_client, WEBSOCKET_EVENT_ANY, on_event, NULL) == ESP_OK;
}

static esp_err_t start(void) {
    return esp_websocket_client_start(s_client);
}

static esp_err_t stop(void) {
    return esp_websocket_client_stop(s_client);
}

static int send_text(const char *text, uint32_t timeout_ms) {
    return esp_websocket_client_send_text(s_client, text, strlen(text),
                                          pdMS_TO_TICKS(timeout_ms));
}

static void retry_in(uint32_t delay_ms) {
    esp_websocket_client_set_reconnect_timeout(s_client, (int)delay_ms);
}

const link_client_t link_client_ws = {init, start, stop, send_text, retry_in};
