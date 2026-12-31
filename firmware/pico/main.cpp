#include "pico/cyw43_arch.h"
#include "pico/stdlib.h"
#include "pico/multicore.h"
#include "pico/util/queue.h"
#include "ws_client.h"
#include "websocket_handler.h"
#include "device_capabilities.h"
#include "multicore/command_queue.h"
#include "multicore/response_queue.h"
#include "multicore/shared_buffers.h"
#include "multicore/core1_worker.h"
#include "multicore/input_watch.h"
#include "multicore/rule_engine.h"
#include "multicore/uart_listen.h"
#include "multicore/offline_store.h"
#include "multicore/saved_config.h"
#include "pico/flash.h"
#include "hardware/watchdog.h"
#include "pico/rand.h"
#include "backoff.h"
#include "utils/json_guard.h"
#include "utils/boot_flags.h"
#include "ota_client.h"
#include "settings_flash.h"
#include "wifi_link.h"
#include "worker_replies.h"
#include "../common/server_address.h"
#include <cstring>
#include <cstdlib>
#include <malloc.h>
#include <string>

// mbedTLS platform time function (required by MBEDTLS_PLATFORM_MS_TIME_ALT)
extern "C" {
#include "mbedtls/platform_time.h"
mbedtls_ms_time_t mbedtls_ms_time(void) {
    return (mbedtls_ms_time_t)to_ms_since_boot(get_absolute_time());
}
}

// Global queues for inter-core communication
queue_t g_command_queue;
queue_t g_response_queue;
queue_t g_gpio_notification_queue;

// Reassembles WebSocket fragments on the main loop (fixed 4.6 KB buffer, no
// heap). The CYW43 callback only hands over whole frames via the SPSC ring.
static WsMessageAssembler g_ws_assembler;

#define WS_PING_INTERVAL_MS 60000
// Retry/auth counters are cleared only after a connection has stayed up this
// long, so a server that accepts the 101 and closes immediately cannot cause a
// reconnect storm at the lowest backoff step.
#define WS_STABLE_CONNECTION_MS 60000

// Hardware watchdog: reboot if the main loop ever stops feeding it (lwIP/TLS
// deadlock, runaway blocking call). RP2040/RP2350 cap the period at ~8.3 s.
#define MAIN_WATCHDOG_TIMEOUT_MS 8000

#define CORE1_STACK_BYTES 4096

// Global WebSocket client pointer for sending responses
static WebsocketClient* g_client = nullptr;

void ws_send_response(const char* json) {
    if (g_client && g_client->is_connected()) {
        g_client->send_text(json);
    }
}

// Parse + dispatch one complete WS message. Runs on the main loop, so heap
// allocation (std::string/picojson) is allowed here.
static void dispatch_ws_message(WebsocketClient& client, const char* data, size_t len) {
    // Pre-scan before picojson: the parser is recursive and a deeply nested
    // (or truncated) frame would exhaust the firmware stack before returning
    // an error. The guard is one allocation-free pass.
    JsonGuardResult guard = json_guard_check(data, len);
    if (guard != JsonGuardResult::Ok) {
        printf("[Main] Rejecting WS message: %s\n", json_guard_reason(guard));
        websocket_error_for_raw_payload(data, len, json_guard_reason(guard));
        return;
    }

    std::string msg(data, len);
    picojson::value v;
    std::string err = picojson::parse(v, msg);
    if (!err.empty() || !v.is<picojson::object>()) {
        if (!err.empty()) printf("[Main] Failed to parse WS message: %s\n", err.c_str());
        websocket_error_for_raw_payload(data, len, "Invalid JSON");
        return;
    }

    const picojson::object& obj = v.get<picojson::object>();
    auto type_it = obj.find("type");
    if (type_it == obj.end() || !type_it->second.is<std::string>()) {
        websocket_error_for_raw_payload(data, len, "Missing message type");
        return;
    }
    const std::string& type = type_it->second.get<std::string>();

    // Keep the legacy rate_limit handling: a server that sends it still gets
    // honored before any command dispatch.
    if (type == "rate_limit") {
        auto pl_it = obj.find("payload");
        if (pl_it != obj.end() && pl_it->second.is<picojson::object>()) {
            const picojson::object& pl = pl_it->second.get<picojson::object>();
            auto retry_it = pl.find("retry_after");
            if (retry_it != pl.end() && retry_it->second.is<double>()) {
                // Clamp to 6 h: retry_secs * 1000 must not overflow uint32 and
                // the reconnect deadline must stay well below 2^31 ms.
                double retry_val = retry_it->second.get<double>();
                if (retry_val < 0) retry_val = 0;
                if (retry_val > 21600.0) retry_val = 21600.0;
                uint32_t retry_secs = (uint32_t)retry_val;
                client.rate_limit_retry_after_ms = retry_secs * 1000U;
                printf("[WS] Rate limited: retry after %u seconds\n", retry_secs);
            }
        }
        return;
    }

    if (type == "ota_begin" || type == "ota_commit") {
        auto payload = obj.find("payload");
        if (payload != obj.end() && payload->second.is<picojson::object>()) {
            ota_client_handle(type, payload->second.get<picojson::object>());
        }
        return;
    }

    handle_websocket_message(v);
}

// Consume frames handed over by the recv callback. Fragment assembly happens
// here (fixed buffer, no IRQ context) and the JSON is parsed once.
static void process_ws_messages(WebsocketClient& client) {
    // Clear stale frames only on a connected -> disconnected transition. Doing
    // it on every disconnected iteration could race the handshake: the CYW43
    // callback can flip connected_state to 2 and push the first frame right
    // after this check, and a blind clear would discard it.
    static bool s_was_connected = false;
    if (!client.is_connected()) {
        if (s_was_connected) {
            s_was_connected = false;
            g_ws_assembler.reset();
            ws_frame_ring_clear();
        }
        return;
    }
    s_was_connected = true;

    ws_frame_t frame;
    while (ws_frame_ring_peek(&frame)) {
        WsFrameHeader header;
        header.opcode = frame.opcode;
        header.fin = frame.fin;
        header.payload_len = frame.len;

        WsMessageAssembler::Result result =
            g_ws_assembler.add(header, (const uint8_t*)frame.data);
        if (result == WsMessageAssembler::Result::ProtocolError) {
            printf("[WS] %s, closing connection\n",
                   g_ws_assembler.error() ? g_ws_assembler.error() : "protocol error");
            g_ws_assembler.reset();
            ws_frame_ring_pop();
            while (ws_frame_ring_peek(&frame)) ws_frame_ring_pop();
            client.request_close();
            return;
        }
        if (result == WsMessageAssembler::Result::Complete) {
            dispatch_ws_message(client, (const char*)g_ws_assembler.data(),
                                g_ws_assembler.size());
            g_ws_assembler.reset();
        }
        ws_frame_ring_pop();
    }

    if (ws_frame_ring_take_overflow()) {
        websocket_error_for_raw_payload(nullptr, 0, "Message queue full");
    }
}

// Boot diagnostics for the handshake telemetry object. The server schema is
// passthrough, so these fields are additive and older servers ignore them.
static const char* reset_reason_string() {
    // A reboot requested by command writes a magic to scratch[0]; that must be
    // reported separately from a watchdog reset (watchdog_caused_reboot() is
    // true for both).
    if (watchdog_hw->scratch[0] == DEVICESDK_REBOOT_SCRATCH_MAGIC) {
        watchdog_hw->scratch[0] = 0;
        return "command_reboot";
    }
    return watchdog_caused_reboot() ? "watchdog" : "power_on";
}

static uint32_t free_heap_bytes() {
    struct mallinfo mi = mallinfo();
    return (uint32_t)(mi.fordblks > 0 ? mi.fordblks : 0);
}

// Sends the results of Core 1. Returns true after the answer to `reboot`.
static bool process_worker_responses() {
    static worker_response_t resp;
    bool reboot = false;
    while (queue_try_remove(&g_response_queue, &resp)) {
        ws_send_response(worker_reply_to_json(resp).c_str());
        reboot |= resp.original_cmd == CMD_REBOOT && resp.status == RESPONSE_SUCCESS;
    }
    return reboot;
}

// Process GPIO notifications from Core 1
static void process_gpio_notifications() {
    gpio_notification_t notification;

    while (queue_try_remove(&g_gpio_notification_queue, &notification)) {
        char rule[16] = "";
        if (notification.event & (RULE_EVENT_LOW | RULE_EVENT_HIGH)) {
            snprintf(rule, sizeof(rule), ",\"rule\":%u", notification.rule);
        }
        char json[128];
        snprintf(json, sizeof(json), "{\"type\":\"%s\",\"payload\":{\"pin\":%u,\"%s\":\"%s\"%s}}",
                 input_message_type(notification.event), notification.pin,
                 input_message_field(notification.event), input_event_name(notification.event), rule);
        ws_send_response(json);
    }
}

static void process_uart_data() {
    static uart_message_t message;
    static char json[UART_MESSAGE_JSON_MAX];
    // A few at a time, so that the answers to commands do not wait.
    for (int i = 0; i < 2 && uart_listen_take(&message); i++) {
        uart_message_to_json(json, message.port, message.data, message.len);
        ws_send_response(json);
    }
}

static void process_offline_readings() {
    const char* message = offline_store_message();
    if (!message) return;
    ws_send_response(message);
    offline_store_message_done();
}

void blink(int count) {
    if (rule_engine_uses_led()) return;
    for (int i = 0; i < count; ++i) {
        cyw43_arch_gpio_put(CYW43_WL_GPIO_LED_PIN, 1);
        sleep_ms(100);
        cyw43_arch_gpio_put(CYW43_WL_GPIO_LED_PIN, 0);
        sleep_ms(100);
    }
}

// The reason is in the handshake after the restart.
static void restart() {
    watchdog_hw->scratch[0] = DEVICESDK_REBOOT_SCRATCH_MAGIC;
    watchdog_reboot(0, 0, 0);
    while (true) tight_loop_contents();
}

int main() {
    // From the first line, because the bootloader needs it too: firmware on
    // trial that stops anywhere restarts, and then the old one comes back.
    watchdog_enable(MAIN_WATCHDOG_TIMEOUT_MS, true);
    stdio_init_all();

    if (cyw43_arch_init()) {
        printf("[Main] The Wi-Fi chip does not answer\n");
        while (true) sleep_ms(1000);  // The watchdog starts it again
    }
    watchdog_update();
    blink(1); // 1. Boot blink (CYW43 must be initialized first for LED control)

    queue_init(&g_command_queue, sizeof(worker_command_t), 8);
    queue_init(&g_response_queue, sizeof(worker_response_t), 16);
    queue_init(&g_gpio_notification_queue, sizeof(gpio_notification_t), 32);
    uart_listen_init();
    shared_buffers_init();
    flash_safe_execute_core_init();

    // Core 1 waits for core1_worker_start(): until then it only stops when this
    // core writes in the flash. It has its own stack. Next to the one of this
    // core, it would leave only 4 KB here, and TLS needs more: 8 KB (SCRATCH_X
    // and SCRATCH_Y) are now free.
    static uint32_t core1_stack[CORE1_STACK_BYTES / sizeof(uint32_t)];
    multicore_launch_core1_with_stack(core1_entry, core1_stack, sizeof(core1_stack));

    settings_load();
    ota_client_init();
    const settings_t& settings = *g_settings;

    // Before the Wi-Fi: the local rules work without it.
    saved_config_init(settings.project_id, settings.device_id);
    core1_worker_init();
    rule_engine_init();
    input_watch_start();
    core1_worker_start();

    wifi_link_start(!ota_client_awaits_commit());

    // Static: the client owns the 4.6 KB rx buffer, which must not sit on the
    // stack.
    static WebsocketClient client;
    g_client = &client;
    const uint16_t mqtt_port = mqtt_port_of(settings.transport);
    if (mqtt_port) client.use_mqtt(mqtt_port, settings.project_id, settings.device_id);

    bool initial_message_sent = false;
    bool was_connected = false;
    bool was_online = false;
    bool rate_limit_logged = false;
    bool attempt_in_flight = false;
    bool wifi_was_up = false;
    uint32_t ws_retry_count = 0;
    uint32_t auth_failures = 0;
    uint32_t last_ping_time = 0;
    uint32_t last_ws_ping_time = 0;
    uint32_t next_attempt_at = 0;
    uint32_t connected_since = 0;

    websocket_handler_init(ws_send_response, nullptr);

    char ws_path[128];
    snprintf(ws_path, sizeof(ws_path), "/v1/projects/%s/devices/%s/connect/websocket",
             settings.project_id, settings.device_id);

    while (true) {
        watchdog_update();

        wifi_link_poll(!ota_client_awaits_commit());
        if (wifi_link_wants_restart()) restart();
        if (wifi_link_is_up() != wifi_was_up) {
            wifi_was_up = !wifi_was_up;
            if (wifi_was_up) {
                blink(2); // 2. Wi-Fi connected blink
                next_attempt_at = to_ms_since_boot(get_absolute_time());
            } else {
                client.request_close();  // Its address may change
            }
        }
        cyw43_arch_poll();
        client.poll(); // Poll for WebSocket events

        // Process raw WS messages (parsed here, off the recv callback)
        process_ws_messages(client);

        // Process responses from Core 1
        if (process_worker_responses()) {
            sleep_ms(100);  // Give time to send the response
            restart();
        }

        // Process GPIO notifications from Core 1
        process_gpio_notifications();
        process_uart_data();
        process_offline_readings();
        if (ota_client_poll(client)) restart();

        uint32_t now = to_ms_since_boot(get_absolute_time());
        core1_set_connected(client.is_connected());

        if (client.is_connected()) {
            if (!was_connected) {
                was_connected = true;
                was_online = true;
                connected_since = now;
            }
            // Only treat the link as healthy after it has stayed up for a
            // minute: a server that accepts the upgrade and closes right away
            // must not reset the backoff on every cycle.
            if ((uint32_t)(now - connected_since) >= WS_STABLE_CONNECTION_MS) {
                ws_retry_count = 0;
                auth_failures = 0;
                rate_limit_logged = false;
            }
            attempt_in_flight = false;

            if (!initial_message_sent) {
                blink(3); // 3. WebSocket connected blink
                // Capabilities handshake: protocol version, identity, the
                // command table this firmware implements (single source of
                // truth in src/device_capabilities.cpp), its frame limits and
                // optional boot telemetry (uptime, heap, RSSI, reset reason).
                int32_t rssi = 0;
                cyw43_wifi_get_rssi(&cyw43_state, &rssi);
                devicesdk_telemetry_t telemetry;
                telemetry.present = true;
                telemetry.uptime_ms = now;
                telemetry.free_heap_bytes = free_heap_bytes();
                telemetry.rssi_dbm = (int16_t)rssi;
                telemetry.reset_reason = reset_reason_string();
                telemetry.failsafe_applied = core1_take_failsafe_applied();
                telemetry.local_rules = rule_engine_count();
                telemetry.offline_readings = offline_store_count();
                devicesdk_update_info_t update;
                update.flash_size = PICO_FLASH_SIZE_BYTES;
                for (int i = 0; i < settings.key_count; i++) {
                    char id[17];
                    settings_key_id(&settings, i, id);
                    update.key_ids.push_back(id);
                }
                std::string conn_msg = devicesdk_build_connected_message(
                    DEVICESDK_BUILD_VERSION, DEVICESDK_DEVICE_TYPE, &telemetry, &update);
                client.send_text(conn_msg.c_str());
                ota_client_report_result(client);
                initial_message_sent = true;
                last_ping_time = now;
                last_ws_ping_time = now;
            }

            if (now - last_ping_time > WS_PING_INTERVAL_MS) {
                client.send_text("{\"type\": \"ping\"}");
                last_ping_time = now;
            }

            // Protocol-level PING: the server PONGs it, which keeps NAT
            // mappings warm and feeds the dead-socket detection in poll().
            if (now - last_ws_ping_time > WS_PING_INTERVAL_MS) {
                client.send_ping();
                last_ws_ping_time = now;
            }
        } else {
            initial_message_sent = false;

            // A working connection dropped (server close, dead socket, WiFi
            // loss): schedule the next attempt with exponential backoff and
            // jitter instead of the old fixed 5 s retry loop.
            if (was_connected) {
                was_connected = false;
                uint32_t delay_ms;
                if (client.rate_limit_retry_after_ms > 0) {
                    delay_ms = client.rate_limit_retry_after_ms;
                    if (!rate_limit_logged) {
                        printf("[Main] Rate limited (close code %u): waiting %lu ms before reconnect\n",
                               client.last_close_code, (unsigned long)delay_ms);
                        rate_limit_logged = true;
                    }
                } else {
                    delay_ms = ws_reconnect_delay_ms(ws_retry_count, get_rand_32());
                    ws_retry_count = ws_retry_count < 10 ? ws_retry_count + 1 : ws_retry_count;
                    printf("[WS] connection lost (close code %u), reconnecting in %lu ms\n",
                           client.last_close_code, (unsigned long)delay_ms);
                }
                next_attempt_at = now + delay_ms;
            }

            // Classify the attempt that just ended, exactly once: 401 means
            // the token is invalid/revoked, so stop hammering the server on a
            // short cycle (probe again after a long suspension instead).
            if (attempt_in_flight && !client.is_connecting()) {
                attempt_in_flight = false;
                uint32_t delay_ms;
                if (client.last_http_status == 401) {
                    auth_failures++;
                    uint32_t suspend_ms = auth_suspend_delay_ms(auth_failures);
                    if (suspend_ms > 0) {
                        delay_ms = suspend_ms;
                        printf("[Main] API token rejected %lu times (HTTP 401); "
                               "suspending reconnect probes for %lu ms\n",
                               (unsigned long)auth_failures, (unsigned long)delay_ms);
                    } else {
                        delay_ms = ws_reconnect_delay_ms(ws_retry_count, get_rand_32());
                        ws_retry_count = ws_retry_count < 10 ? ws_retry_count + 1 : ws_retry_count;
                        printf("[Main] API token rejected (HTTP 401), retrying in %lu ms\n",
                               (unsigned long)delay_ms);
                    }
                } else {
                    auth_failures = 0;
                    if (client.rate_limit_retry_after_ms > 0) {
                        delay_ms = client.rate_limit_retry_after_ms;
                        if (!rate_limit_logged) {
                            printf("[Main] Rate limited (close code %u): waiting %lu ms before reconnect\n",
                                   client.last_close_code, (unsigned long)delay_ms);
                            rate_limit_logged = true;
                        }
                    } else {
                        delay_ms = ws_reconnect_delay_ms(ws_retry_count, get_rand_32());
                        ws_retry_count = ws_retry_count < 10 ? ws_retry_count + 1 : ws_retry_count;
                        printf("[WS] connect attempt failed (HTTP %u), retrying in %lu ms\n",
                               (unsigned)client.last_http_status, (unsigned long)delay_ms);
                    }
                }
                next_attempt_at = now + delay_ms;
            }

            if (!attempt_in_flight && wifi_link_is_up() && settings.token[0] &&
                (int32_t)(now - next_attempt_at) >= 0) {
                // Reset per-attempt state before reconnecting.
                client.rate_limit_retry_after_ms = 0;
                client.last_close_code = 0;
                client.last_http_status = 0;
                rate_limit_logged = false;

                client.close_connection();
                if (client.connect(settings.host, ws_path, settings.token)) {
                    attempt_in_flight = true;
                    // Blink twice to indicate reconnection attempt
                    if (was_online) blink(2);
                } else {
                    next_attempt_at = now + 1000;
                }
            }
        }

        watchdog_update();
        sleep_ms(1);
    }
}
