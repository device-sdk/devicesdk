#include "ws_link.h"

#include <stdio.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "cJSON.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_tls_errors.h"
#include "esp_websocket_client.h"
#include "esp_wifi.h"

#include "command_queue.h"
#include "config.h"
#include "deep_sleep.h"
#include "device_capabilities.h"
#include "device_config.h"
#include "device_replies.h"
#include "display.h"
#include "hal.h"
#include "heap_guard.h"
#include "heap_guard_state.h"
#include "ota_client.h"
#include "trust_store.h"
#include "websocket_handler.h"
#include "offline_store.h"
#include "rule_engine.h"
#include "worker_task.h"
#include "ws_frame_tail.h"
#include "ws_json_guard.h"
#include "ws_rate_limit.h"
#include "ws_reconnect.h"
#include "ws_rx_state.h"

static const char *TAG = "DeviceSDK";

static esp_websocket_client_handle_t ws_client = NULL;
// Pinned-CA TLS (plans/017 P4): PEM bundle built from the trust store in RAM.
static char *s_ca_pem = NULL;
static size_t s_ca_pem_len = 0;
static bool s_use_tls = true;
static volatile uint32_t last_ping_time = 0;
static volatile bool ws_connected = false;
static uint32_t rate_limit_retry_after_ms = 0;
static uint32_t rate_limit_reconnect_at_ms = 0;

// The server rejects the WS upgrade with HTTP 401 when the API token is
// invalid; without a stop, the client would auto-reconnect every 10s forever.
// Instead: a few quick retries, then a 30-minute suspension. That keeps a
// revoked token off the server (2 attempts/hour) while still recovering on
// its own from a transient 401 (server restarting, auth backend not ready)
// without needing a reflash.
static int ws_auth_failure_count = 0;
static volatile bool ws_rate_limit_stop_requested = false;
static volatile bool ws_auth_stop_requested = false;
static volatile bool ws_reconnect_stop_requested = false;
// ws_client_start() already evaluated heap_guard; the first BEFORE_CONNECT of
// that client skips the duplicate check, while every automatic retry after a
// TLS/link failure re-enters heap_guard (see devicesdk_ws_retry_guard_*).
static volatile bool s_ws_guard_done_on_start = false;
static volatile bool ws_stop_by_us = false;
static volatile bool ws_auth_suspended = false;
static uint32_t ws_auth_retry_at_ms = 0;
static uint32_t ws_restart_at_ms = 0;
// Reconnect policy (dedupe per drop, backoff ladder). Pure and host-tested.
static ws_reconnect_t s_reconnect;
// Whether we believe the client task is running. ESP_FAIL from start() means
// "already started" only in that case; otherwise it is a real failure.
static volatile bool ws_client_running = false;
// Written by the WebSocket client task, read by the websocket task. A bool is
// a single-byte store on this core; volatile documents the cross-task access.
static volatile bool ws_user_commands_seen = false;
// One desired panel state instead of independent flags: a flap could set both
// and leave the panel showing the wrong thing.
typedef enum {
    WS_DISPLAY_NONE = 0,
    WS_DISPLAY_CONNECTED,
    WS_DISPLAY_SERVER,
} ws_display_state_t;
static volatile ws_display_state_t ws_display_target = WS_DISPLAY_NONE;
static ws_display_state_t ws_display_shown = WS_DISPLAY_NONE;
// After the 5 fast probes, the device retries at most once every 30 minutes
// (i.e. 5 handshakes + 2 probes per hour), which keeps a revoked token off
// the server without bricking the device on a transient 401.
#define WS_AUTH_RETRY_MS (30u * 60u * 1000u)

// Reassembly buffer for WS messages larger than the client's rx buffer
// (buffer_size = 2048). The REST sendCommand endpoint caps the payload at
// 4096 bytes of JSON (plus type/id envelope), so 4.5 KB covers those; the
// runtime DEVICE.sendCommand path is not capped, and such frames go through
// the oversize drop + command_error path below.
#define WS_RX_FRAME_MAX 4608
_Static_assert(WS_RX_FRAME_MAX == DEVICESDK_MAX_FRAME_BYTES,
               "announced max_frame_bytes must match the WS reassembly buffer");
// +1 for the NUL terminator: a frame of exactly WS_RX_FRAME_MAX bytes is
// accepted, matching the announced limit.
static char s_ws_rx_frame[WS_RX_FRAME_MAX + 1];
static ws_rx_state_t s_ws_rx;

void devicesdk_on_user_command(void) {
    if (ws_user_commands_seen) return;
    ws_user_commands_seen = true;
    display_boot_owned_by_user();
}

// Counters for the diagnostic heartbeat (Kconfig, off by default).
static uint32_t s_ws_oversize_drops = 0;
static uint32_t s_ws_out_of_order_drops = 0;

static const char *s_reset_reason = "unknown";

// The server serialises commands as `{...command, id}`, so the id is the last
// field: by the time an oversize frame is detected it has not arrived yet.
// While dropping, the tail of the frame is retained; when the final chunk
// arrives, the last `"id"` is extracted and answered with a command_error so
// the server's pending command resolves instead of timing out.
static void report_dropped_message(ws_rx_drop_reason_t reason) {
    const char *error = "Message too large";
    if (reason == WS_RX_DROP_OUT_OF_ORDER) {
        s_ws_out_of_order_drops++;
        error = "WebSocket frame out of order";
    } else {
        s_ws_oversize_drops++;
    }
    char id[MAX_MESSAGE_ID_LEN];
    if (ws_frame_tail_last_id(&s_ws_rx.tail, id, sizeof(id))) {
        devicesdk_ws_send_error(id, error);
    } else {
        devicesdk_ws_send_error("", error);
    }
    ws_rx_state_reset(&s_ws_rx);
}

bool ws_link_is_connected(void) {
    return ws_connected;
}

void ws_link_send(const char *text) {
    if (ws_client && ws_connected) {
        // Bounded timeout so a backed-up TX path can't stall the websocket
        // task (pings, reconnect logic) indefinitely.
        int ret = esp_websocket_client_send_text(ws_client, text, strlen(text), 2000 / portTICK_PERIOD_MS);
        if (ret < 0) {
            ESP_LOGE(TAG, "Failed to send WS message (ret=%d)", ret);
        }
    }
}

// Shared teardown for every way the WebSocket link can drop (DISCONNECTED,
// CLOSED). Must run in the WS client event task: it only sets flags, never
// calls stop()/start() (the client forbids those from its own event handler).
static void handle_ws_link_down(const char *why, ws_link_event_t event) {
    ESP_LOGI(TAG, "WebSocket link down (%s)", why);
    ws_connected = false;
    heap_guard_note_connect_failure();
    ws_rx_state_reset(&s_ws_rx);
    // The panel swap and the blink run from ws_link_task: doing I2C/GPIO
    // work (and 600 ms of delays) inside this task used to stall PING/PONG.
    ws_display_target = WS_DISPLAY_SERVER;

    if (rate_limit_retry_after_ms > 0) {
        uint32_t now_ms = xTaskGetTickCount() * portTICK_PERIOD_MS;
        rate_limit_reconnect_at_ms = now_ms + rate_limit_retry_after_ms;
        ESP_LOGW(TAG, "Rate limited: waiting %lu ms before reconnecting",
                 (unsigned long)rate_limit_retry_after_ms);
        rate_limit_retry_after_ms = 0;
        // Stop from the websocket task, not inside the event handler.
        ws_rate_limit_stop_requested = true;
        return;
    }

    // Exponential backoff with jitter for the implicit auto-reconnect. The
    // library's fixed 10 s interval hammers a down/erroring server forever;
    // 1,2,4,8,16 then 30 s (+/- jitter) recovers fast and stays quiet. A drop
    // reported as DISCONNECTED+CLOSED advances the ladder once; every failed
    // attempt (DISCONNECTED with no preceding CONNECTED) advances it.
    if (ws_reconnect_link_down(&s_reconnect, event) && ws_client) {
        uint32_t delay_ms = ws_reconnect_delay(&s_reconnect, esp_random());
        esp_websocket_client_set_reconnect_timeout(ws_client, (int)delay_ms);
        ESP_LOGI(TAG, "next WebSocket attempt in %lu ms (retry %lu)",
                 (unsigned long)delay_ms, (unsigned long)s_reconnect.retries);
    }
}

// noinline: its 1.5 KB buffer must not be part of the stack frame that handles
// every message. The client task has only 6 KB.
static void __attribute__((noinline)) send_handshake(void) {
    // Capabilities handshake: protocol version, identity, the
    // command table this firmware implements (single source of
    // truth in device_capabilities.c) and its frame limits.
    char conn_msg[DEVICESDK_CONNECTED_MESSAGE_MAX_LEN];
    devicesdk_telemetry_t telemetry = {0};
    telemetry.uptime_ms = (uint32_t)(esp_timer_get_time() / 1000);
    telemetry.free_heap_bytes = (uint32_t)esp_get_free_heap_size();
    telemetry.largest_free_block_bytes =
        (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT);
    wifi_ap_record_t ap_info;
    if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
        telemetry.has_rssi = true;
        telemetry.rssi_dbm = (int16_t)ap_info.rssi;
    }
    telemetry.reset_reason = s_reset_reason;
    telemetry.failsafe_applied = worker_take_failsafe_applied();
    telemetry.local_rules = rule_engine_count();
    telemetry.offline_readings = offline_store_count();
    if (devicesdk_build_connected_message(
            DEVICESDK_FIRMWARE_VERSION, DEVICESDK_DEVICE_TYPE,
            &telemetry, conn_msg, sizeof(conn_msg))) {
        // Bounded timeout: portMAX_DELAY on a wedged TX path would
        // block the client task forever (and the server would keep
        // a half-dead connection). On failure, force a reconnect.
        int sent = esp_websocket_client_send_text(
            ws_client, conn_msg, strlen(conn_msg),
            5000 / portTICK_PERIOD_MS);
        if (sent < 0) {
            ESP_LOGE(TAG, "Failed to send device_connected (ret=%d); reconnecting", sent);
            ws_reconnect_stop_requested = true;
        } else {
            ESP_LOGI(TAG, "Sent device_connected handshake (protocol %d, %u capabilities)",
                     DEVICESDK_PROTOCOL_VERSION,
                     (unsigned)DEVICESDK_COMMAND_CAPABILITY_COUNT);
            ota_client_report_result();
        }
    } else {
        ESP_LOGE(TAG, "Failed to build device_connected handshake (buffer too small)");
    }
}

static void websocket_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data) {
    esp_websocket_event_data_t *data = (esp_websocket_event_data_t *)event_data;
    switch (event_id) {
        case WEBSOCKET_EVENT_BEFORE_CONNECT:
            // A new attempt starts: a following down event is a new failure
            // even if the previous event was the other kind of down report.
            ws_reconnect_attempt_started(&s_reconnect);
            ESP_LOGI("Heap", "before TLS/WS: free=%u largest=%u",
                     (unsigned)esp_get_free_heap_size(),
                     (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT));
            // The client library's automatic reconnects bypass ws_client_start,
            // so evaluate heap_guard here before every retry as well. This
            // counts consecutive reduced-threshold TLS failures (heap_frag) and
            // reaches the bounded heap_low restart path after the budget.
            if (s_use_tls &&
                devicesdk_ws_retry_guard_should_guard(&s_ws_guard_done_on_start)) {
                if (!heap_guard(DEVICESDK_HEAP_STAGE_TLS_CONNECT)) {
                    // Restart path: esp_restart() does not return; keep a safe
                    // fallback request if it ever did.
                    ws_reconnect_stop_requested = true;
                }
            }
            break;
        case WEBSOCKET_EVENT_CONNECTED:
            ESP_LOGI(TAG, "WEBSOCKET_EVENT_CONNECTED");
            ESP_LOGI("Heap", "after TLS/WS: free=%u largest=%u",
                     (unsigned)esp_get_free_heap_size(),
                     (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT));
            heap_guard_reset();
            ws_connected = true;
            ws_auth_failure_count = 0;
            ws_auth_suspended = false;
            ws_reconnect_connected(&s_reconnect);
            // A successful handshake supersedes every pending restart timer.
            ws_restart_at_ms = 0;
            rate_limit_reconnect_at_ms = 0;
            ws_auth_retry_at_ms = 0;
            if (ws_client) esp_websocket_client_set_reconnect_timeout(ws_client, 1000);
            // Panel/blink work is deferred to ws_link_task so this task keeps
            // servicing PING/PONG while the display renders.
            ws_display_target = WS_DISPLAY_CONNECTED;
            send_handshake();
            last_ping_time = xTaskGetTickCount() * portTICK_PERIOD_MS;
            break;
        case WEBSOCKET_EVENT_DISCONNECTED:
            ESP_LOGI(TAG, "WEBSOCKET_EVENT_DISCONNECTED");
            handle_ws_link_down("disconnected", WS_LINK_EV_DISCONNECTED);
            break;
        case WEBSOCKET_EVENT_CLOSED:
            // With enable_close_reconnect the library reports a clean
            // server-initiated close (restart, logout, token rotation) as
            // CLOSED and reconnects itself. Without treating CLOSED as a
            // disconnect, ws_connected stayed true and the device never came
            // back. Order: CLOSED then, only if reconnect is disabled, FINISH.
            ESP_LOGW(TAG, "WEBSOCKET_EVENT_CLOSED (server closed the connection)");
            handle_ws_link_down("closed", WS_LINK_EV_CLOSED);
            break;
        case WEBSOCKET_EVENT_FINISH:
            // The client task exited (stop() or a close when reconnecting was
            // disabled). If nobody asked for it, bring the client back up:
            // otherwise the device stays offline until a power cycle.
            ESP_LOGW(TAG, "WEBSOCKET_EVENT_FINISH");
            ws_connected = false;
            heap_guard_note_connect_failure();
            ws_client_running = false;
            ws_rx_state_reset(&s_ws_rx);
            // stop() dispatches FINISH synchronously, so ws_stop_by_us tells
            // an expected exit from a task that died on its own.
            if (ws_reconnect_finish_restart(
                    ws_stop_by_us, ws_auth_stop_requested,
                    ws_rate_limit_stop_requested, ws_auth_suspended,
                    ws_auth_retry_at_ms, rate_limit_reconnect_at_ms)) {
                uint32_t now_ms = xTaskGetTickCount() * portTICK_PERIOD_MS;
                ws_restart_at_ms = now_ms + 2000;
                ws_display_target = WS_DISPLAY_SERVER;
                ESP_LOGW(TAG, "WebSocket task exited unexpectedly; restarting in 2 s");
            }
            break;
        case WEBSOCKET_EVENT_DATA: {
            // The reassembly state machine (ws_rx_state.c) handles the
            // chunked-single-frame case, RFC 6455 continuation frames, control
            // opcodes, out-of-order chunks and the exact size limit. It returns
            // at most one event per chunk.
            ws_rx_chunk_t chunk = {
                .data = data->data_ptr,
                .len = (size_t)(data->data_len > 0 ? data->data_len : 0),
                .offset = (size_t)(data->payload_offset > 0 ? data->payload_offset : 0),
                .total = (size_t)(data->payload_len > 0 ? data->payload_len : 0),
                .opcode = (uint8_t)(data->op_code & 0x0f),
                .fin = data->fin,
            };
            ws_rx_event_t event = ws_rx_state_feed(&s_ws_rx, &chunk);
            if (event == WS_RX_DROPPED) {
                ESP_LOGE(TAG, "Dropping WS message (%s)",
                         s_ws_rx.drop_reason == WS_RX_DROP_OVERSIZE
                             ? "too large" : "frame out of order");
                report_dropped_message(s_ws_rx.drop_reason);
                break;
            }
            if (event != WS_RX_MESSAGE) break;

            const char *message = s_ws_rx.buf;
            size_t message_len = s_ws_rx.len;
            ESP_LOGD(TAG, "Received: %s", message);

            // Nesting guard before cJSON_Parse/cJSON_Delete (both recursive).
            if (!ws_json_depth_ok(message, message_len, WS_JSON_MAX_DEPTH)) {
                ESP_LOGE(TAG, "Frame nesting exceeds %d levels, dropping", WS_JSON_MAX_DEPTH);
                ws_frame_tail_t tail;
                ws_frame_tail_reset(&tail);
                ws_frame_tail_push(&tail, message, message_len);
                char id[MAX_MESSAGE_ID_LEN];
                if (ws_frame_tail_last_id(&tail, id, sizeof(id))) {
                    devicesdk_ws_send_error(id, "Message nesting too deep");
                }
                ws_rx_state_reset(&s_ws_rx);
                break;
            }

            // Parse once: the rate_limit check and the dispatcher share the
            // same tree (this used to parse/delete every frame twice).
            cJSON *json = cJSON_Parse(message);
            if (!json) {
                ESP_LOGE(TAG, "Failed to parse JSON: %.64s", message);
                ws_frame_tail_t tail;
                ws_frame_tail_reset(&tail);
                ws_frame_tail_push(&tail, message, message_len);
                char id[MAX_MESSAGE_ID_LEN];
                if (ws_frame_tail_last_id(&tail, id, sizeof(id))) {
                    devicesdk_ws_send_error(id, "Invalid JSON or not enough memory");
                } else {
                    devicesdk_ws_send_error("", "Invalid JSON or not enough memory");
                }
            } else {
                cJSON *type_field = cJSON_GetObjectItem(json, "type");
                if (type_field && cJSON_IsString(type_field) &&
                    strcmp(type_field->valuestring, "ota_begin") == 0) {
                    ota_client_handle_begin(cJSON_GetObjectItem(json, "payload"));
                } else if (type_field && cJSON_IsString(type_field) &&
                           strcmp(type_field->valuestring, "ota_commit") == 0) {
                    ota_client_handle_commit(cJSON_GetObjectItem(json, "payload"));
                } else if (type_field && cJSON_IsString(type_field) &&
                    strcmp(type_field->valuestring, "rate_limit") == 0) {
                    cJSON *payload_field = cJSON_GetObjectItem(json, "payload");
                    cJSON *retry_after = payload_field
                        ? cJSON_GetObjectItem(payload_field, "retry_after") : NULL;
                    if (retry_after && cJSON_IsNumber(retry_after)) {
                        rate_limit_retry_after_ms = ws_retry_after_ms(retry_after->valuedouble);
                        ESP_LOGW(TAG, "Rate limited: retry after %lu ms",
                                 (unsigned long)rate_limit_retry_after_ms);
                    }
                } else {
                    handle_websocket_message_json(json);
                }
                cJSON_Delete(json);
            }
            ws_rx_state_reset(&s_ws_rx);
            break;
        }
        case WEBSOCKET_EVENT_ERROR:
            if (data->error_handle.esp_transport_sock_errno != 0) {
                int ws_err = data->error_handle.esp_transport_sock_errno;
                ESP_LOGI(TAG, "WEBSOCKET_EVENT_ERROR: %s (errno=%d)",
                         strerror(ws_err), ws_err);
            } else {
                ESP_LOGI(TAG, "WEBSOCKET_EVENT_ERROR: %s",
                         esp_err_to_name(data->error_handle.esp_tls_last_esp_err));
            }
            // The server answers the upgrade request with HTTP 401 when the
            // API token is invalid or the device was revoked. After a few fast
            // retries, suspend for WS_AUTH_RETRY_MS so a revoked token cannot
            // hammer the server, without bricking the device on a transient
            // 401. The count resets on any successful connection.
            if (data->error_handle.esp_ws_handshake_status_code == 401) {
                ws_auth_failure_count++;
                if (ws_reconnect_auth_suspend(ws_auth_failure_count, ws_auth_suspended)) {
                    ws_auth_suspended = true;
                    ws_auth_stop_requested = true;
                    ESP_LOGE(TAG, "Server rejected the API token (HTTP 401) %d times. "
                             "Suspending reconnects for %u minutes; re-flash this "
                             "device with a valid token.",
                             ws_auth_failure_count, (unsigned)(WS_AUTH_RETRY_MS / 60000));
                }
            }
            switch (data->error_handle.esp_tls_last_esp_err) {
                case ESP_ERR_ESP_TLS_CANNOT_RESOLVE_HOSTNAME:
                case ESP_ERR_ESP_TLS_FAILED_CONNECT_TO_HOST:
                case ESP_ERR_ESP_TLS_CONNECTION_TIMEOUT:
                    // The server or the network is down. This is not a lack of
                    // memory: a restart would only lose the state of the pins.
                    heap_guard_note_network_failure();
                    break;
                default:
                    heap_guard_note_connect_failure();
            }
            break;
    }
}

// stop()/start() wrappers. Both must only run from ws_link_task: the client
// forbids them inside its own event handler.
void ws_link_stop(void) {
    if (!ws_client) return;
    ws_stop_by_us = true;
    // stop() blocks until the client task has dispatched FINISH and set
    // STOPPED_BIT, so a FINISH seen from here on belongs to this stop. It
    // returns ESP_FAIL when the client is not running, in which case no
    // FINISH will ever arrive.
    esp_err_t err = esp_websocket_client_stop(ws_client);
    // Do not depend on a DISCONNECTED event to observe the stop: some paths
    // (server close with reconnect disabled, a failed start) emit none.
    ws_connected = false;
    ws_client_running = false;
    ws_stop_by_us = false;
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "esp_websocket_client_stop: %s", esp_err_to_name(err));
    }
}

static bool ws_client_start(void) {
    if (!ws_client) return false;
    if (s_use_tls && !s_ca_pem) {
        ESP_LOGE(TAG, "TLS required but the trust store has no CA; refusing ws:// fallback");
        return false;
    }
    if (s_use_tls) {
        if (!heap_guard(DEVICESDK_HEAP_STAGE_TLS_CONNECT)) return false;
        // Set before start(): the client task may dispatch BEFORE_CONNECT
        // before esp_websocket_client_start() returns to this task.
        devicesdk_ws_retry_guard_mark_start(&s_ws_guard_done_on_start);
    }
    esp_err_t err = esp_websocket_client_start(ws_client);
    if (err == ESP_OK) {
        ws_client_running = true;
        return true;
    }
    if (ws_client_running) {
        // ESP_FAIL is also what "The client has started" returns; the task is
        // alive and will reconnect by itself. No new attempt was started here,
        // so the pending first-BEFORE_CONNECT handoff is cancelled.
        devicesdk_ws_retry_guard_cancel_start(&s_ws_guard_done_on_start);
        ESP_LOGW(TAG, "esp_websocket_client_start: %s (already started)",
                 esp_err_to_name(err));
        return true;
    }
    devicesdk_ws_retry_guard_cancel_start(&s_ws_guard_done_on_start);
    ESP_LOGE(TAG, "esp_websocket_client_start failed: %s", esp_err_to_name(err));
    heap_guard_note_connect_failure();
    return false;
}

void ws_link_load_ca(void) {
    const devicesdk_trust_store_t *trust = devicesdk_trust_current();
    ESP_LOGI(TAG, "Trust store: seq=%u keys=%u cas=%u",
             (unsigned)trust->trust_seq, (unsigned)trust->n_keys,
             (unsigned)trust->n_cas);
    s_ca_pem = devicesdk_trust_build_ca_pem(trust, &s_ca_pem_len);
    if (s_ca_pem) {
        ESP_LOGI(TAG, "Pinned CA bundle: %u bytes", (unsigned)s_ca_pem_len);
    } else {
        ESP_LOGW(TAG, "No pinned CA in the trust store; TLS connections are refused");
    }
}

const char *ws_link_ca_pem(size_t *len) {
    *len = s_ca_pem_len;
    return s_ca_pem;
}

void ws_link_init(const char *reset_reason) {
    s_reset_reason = reset_reason;
    ws_rx_state_init(&s_ws_rx, s_ws_rx_frame, WS_RX_FRAME_MAX);
}

void ws_link_restart_in(uint32_t delay_ms) {
    ws_restart_at_ms = xTaskGetTickCount() * portTICK_PERIOD_MS + delay_ms;
}

void ws_link_get_stats(ws_link_stats_t *stats) {
    *stats = (ws_link_stats_t){
        .connected = ws_connected,
        .retries = s_reconnect.retries,
        .auth_failures = ws_auth_failure_count,
        .oversize_drops = s_ws_oversize_drops,
        .out_of_order_drops = s_ws_out_of_order_drops,
    };
}

void ws_link_task(void *pvParameters) {
    ESP_LOGI(TAG, "WebSocket task started");

    char ws_path[256];
    snprintf(ws_path, sizeof(ws_path), "/v1/projects/%s/devices/%s/connect/websocket", device_config.project_id, device_config.device_id);

    char uri[512];
    char auth_header[256];
    // TLS is mandatory. The only plaintext path is a development build with
    // CONFIG_DEVICESDK_ALLOW_PLAINTEXT and an explicit :port host; there is no
    // automatic wss -> ws fallback.
    bool allow_plaintext = false;
#ifdef CONFIG_DEVICESDK_ALLOW_PLAINTEXT
    allow_plaintext = true;
#endif
    const bool use_tls = !(allow_plaintext && strchr(device_config.api_host, ':') != NULL);
    s_use_tls = use_tls;
    if (!use_tls) {
        ESP_LOGW(TAG, "PLAINTEXT ws:// enabled by explicit development flag");
    }
    snprintf(uri, sizeof(uri), "%s://%s%s", use_tls ? "wss" : "ws", device_config.api_host, ws_path);
    ESP_LOGI(TAG, "connecting to %s", uri);
    snprintf(auth_header, sizeof(auth_header), "Authorization: Bearer %s\r\n", device_config.api_token);
    size_t token_len = strlen(device_config.api_token);
    ESP_LOGI(TAG, "using api token ...%s",
             token_len >= 4 ? device_config.api_token + token_len - 4 : "????");

    esp_websocket_client_config_t websocket_cfg = {
        .uri = uri,
        .headers = auth_header,
        .transport = use_tls ? WEBSOCKET_TRANSPORT_OVER_SSL : WEBSOCKET_TRANSPORT_OVER_TCP,
        .cert_pem = use_tls ? s_ca_pem : NULL,
        .cert_len = use_tls ? s_ca_pem_len + 1 : 0,
        .skip_cert_common_name_check = false,
        // Incoming server frames can exceed the 1024-byte default
        // (display_update framebuffers, script env blobs, etc.).
        .buffer_size = 2048,
        // Dead-socket detection. A half-open TCP drop (home-router/NAT idle
        // timeout, ~15 min) otherwise goes unnoticed: the app-level
        // {"type":"ping"} text frame below is fire-and-forget (the server never
        // replies to it), so the client keeps believing it is connected, never
        // reconnects, and the server's connection-gated cron alarm stays
        // cancelled forever — the device shows "online" while its clock/cron
        // freezes (see repo TROUBLESHOOT.md, "Per-device cron stops firing
        // after ~15 min"). Enabling protocol-level WebSocket PING/PONG fixes
        // this from the device side: the runtime PONGs every PING for free
        // without waking the hibernating server object, so a missing PONG
        // within pingpong_timeout_sec proves the path is dead and tears the
        // connection down, triggering the client's built-in auto-reconnect
        // (re-sends device_connected → server re-arms the cron). The steady
        // PING traffic also keeps NAT mappings warm, avoiding the idle drop in
        // the first place. TCP keep-alive is a second, lower-layer backstop.
        // This task runs websocket_event_handler, including cJSON and the
        // command parser. Keep large buffers out of that path.
        .task_stack = 8 * 1024,
        .ping_interval_sec = 20,
        .pingpong_timeout_sec = 10,
        .keep_alive_enable = true,
        .keep_alive_idle = 15,
        .keep_alive_interval = 15,
        .keep_alive_count = 3,
        // Without this, a clean server close (restart, logout, token rotation)
        // stops the client task for good: 1.6.0 dispatches CLOSED + FINISH and
        // never reconnects. With it, CLOSED is just another link-down.
        .enable_close_reconnect = true,
    };

    ws_client = esp_websocket_client_init(&websocket_cfg);
    esp_websocket_register_events(ws_client, WEBSOCKET_EVENT_ANY, websocket_event_handler, NULL);
    // Show "Server" while the WebSocket connection is in progress; the
    // WEBSOCKET_EVENT_CONNECTED handler swaps it to "Connected" on success, so
    // a panel stuck on "Server" means the server connection never completed.
    display_boot_text("Server");
    if (!ws_client_start()) {
        // Start from the loop's retry block instead of blocking here.
        ws_restart_at_ms = xTaskGetTickCount() * portTICK_PERIOD_MS + 5000;
        ESP_LOGE(TAG, "Initial WebSocket start failed; retrying in 5 s");
    }

    while (1) {
        uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;

        // Deferred panel/LED feedback from the connection events (I2C/GPIO
        // work must not run in the WS client task). Only the latest desired
        // state is painted, so a flap cannot leave a stale message.
        ws_display_state_t want_display = ws_display_target;
        if (want_display != ws_display_shown) {
            ws_display_shown = want_display;
            if (want_display == WS_DISPLAY_CONNECTED) {
                display_boot_text("Connected");
                // Only announce the connection before user code has touched
                // the hardware; blinking later could stomp a user PWM/strip.
                if (!ws_user_commands_seen && !deep_sleep_woke()) devicesdk_hal_blink_led(3);
            } else if (want_display == WS_DISPLAY_SERVER) {
                display_boot_text("Server");
            }
        }

        ota_client_poll();
        deep_sleep_poll(ws_connected);
        if (ws_connected) {
            // Process responses from worker task and send via WebSocket
            device_replies_send_responses();
            device_replies_send_gpio_changes();
            device_replies_send_uart_data();

            // Ping keepalive
            if (now - last_ping_time > DEVICESDK_PING_INTERVAL_MS) {
                ws_link_send("{\"type\":\"ping\"}");
                last_ping_time = now;
            }
        } else {
            // Nobody is draining the queues while offline: drop stale work so
            // the worker can never block on a full response queue.
            device_replies_discard();
        }

        // Stops are requested by the event handler (which must never call
        // stop() itself) and executed here. Every branch ends with ws_connected
        // false and a timer that restarts the client.
        if (ws_rate_limit_stop_requested) {
            ws_rate_limit_stop_requested = false;
            ws_link_stop();
            if (rate_limit_reconnect_at_ms == 0) {
                ws_restart_at_ms = now + 5000;
            }
        } else if (ws_auth_stop_requested) {
            ws_auth_stop_requested = false;
            ws_link_stop();
            ws_auth_retry_at_ms = now + WS_AUTH_RETRY_MS;
            ws_restart_at_ms = 0;
            ESP_LOGW(TAG, "WebSocket suspended; next token probe in %u min",
                     (unsigned)(WS_AUTH_RETRY_MS / 60000));
        } else if (ws_reconnect_stop_requested) {
            ws_reconnect_stop_requested = false;
            ws_link_stop();
            ws_restart_at_ms = now + 1500;
        }

        // Delayed restarts (rate limit, auth suspension, forced reconnect).
        // Signed comparisons keep these correct across the 32-bit tick wrap.
        if (!ws_connected) {
            if (rate_limit_reconnect_at_ms != 0 &&
                (int32_t)(now - rate_limit_reconnect_at_ms) >= 0) {
                rate_limit_reconnect_at_ms = 0;
                ESP_LOGI(TAG, "Reconnecting after rate limit delay");
                if (!ws_client_start()) ws_restart_at_ms = now + 5000;
            } else if (ws_auth_retry_at_ms != 0 &&
                       (int32_t)(now - ws_auth_retry_at_ms) >= 0) {
                ws_auth_retry_at_ms = 0;
                ws_auth_failure_count = 0;
                ws_auth_suspended = false;
                ESP_LOGI(TAG, "Retrying the API token after the suspension window");
                if (!ws_client_start()) ws_restart_at_ms = now + 5000;
            } else if (ws_restart_at_ms != 0 &&
                       (int32_t)(now - ws_restart_at_ms) >= 0) {
                ws_restart_at_ms = 0;
                ESP_LOGW(TAG, "Restarting the WebSocket client");
                if (!ws_client_start()) {
                    ESP_LOGE(TAG, "esp_websocket_client_start failed; retrying in 5 s");
                    ws_restart_at_ms = now + 5000;
                }
            }
        }

        vTaskDelay(10 / portTICK_PERIOD_MS);
    }
}
