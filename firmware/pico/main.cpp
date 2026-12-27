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
#include "lwip/netif.h"
#include "lwip/ip4_addr.h"
#include "backoff.h"
#include "utils/json_guard.h"
#include "utils/boot_flags.h"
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

// Process responses from Core 1 and send via WebSocket
static void process_worker_responses() {
    worker_response_t resp;

    while (queue_try_remove(&g_response_queue, &resp)) {
        picojson::object response;
        picojson::object payload;

        // Set message ID if present
        std::string msg_id = resp.message_id;

        if (resp.status == RESPONSE_ERROR) {
            response["type"] = picojson::value("command_error");
            payload["error"] = picojson::value(resp.error_msg);
        } else {
            switch (resp.original_cmd) {
                case CMD_GPIO_SET: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("set_gpio_state");
                    payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_GPIO_GET_DIGITAL: {
                    response["type"] = picojson::value("pin_state_update");
                    payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                    payload["mode"] = picojson::value("digital");
                    payload["value"] = picojson::value(resp.data.gpio.digital_value ? "high" : "low");
                    break;
                }
                case CMD_GPIO_GET_ANALOG: {
                    response["type"] = picojson::value("pin_state_update");
                    payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                    payload["mode"] = picojson::value("analog");
                    payload["value"] = picojson::value((double)resp.data.gpio.analog_value);
                    break;
                }
                case CMD_GPIO_CONFIGURE_INPUT:
                case CMD_GPIO_DISABLE_MONITORING: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("configure_gpio_input_monitoring");
                    payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                    payload["status"] = picojson::value(
                        resp.original_cmd == CMD_GPIO_DISABLE_MONITORING ? "monitoring_disabled" : "monitoring_enabled");
                    break;
                }
                case CMD_BUTTON_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("configure_button");
                    payload["pin"] = picojson::value((double)resp.data.gpio.pin);
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_PWM_SET: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("set_pwm_state");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_I2C_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("i2c_configure");
                    payload["bus"] = picojson::value((double)resp.data.i2c_configure.bus);
                    payload["sda_pin"] = picojson::value((double)resp.data.i2c_configure.sda_pin);
                    payload["scl_pin"] = picojson::value((double)resp.data.i2c_configure.scl_pin);
                    payload["frequency"] = picojson::value((double)resp.data.i2c_configure.frequency);
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_I2C_SCAN: {
                    // Contract (responses.ts I2cScanResult): { bus, addresses_found: string[] }
                    response["type"] = picojson::value("i2c_scan_result");
                    payload["bus"] = picojson::value((double)resp.data.i2c_scan.bus);
                    picojson::array addresses_found;
                    for (uint8_t i = 0; i < resp.data.i2c_scan.count; i++) {
                        char addr[8];
                        snprintf(addr, sizeof(addr), "0x%02X", resp.data.i2c_scan.addresses[i]);
                        addresses_found.push_back(picojson::value(addr));
                    }
                    payload["addresses_found"] = picojson::value(addresses_found);
                    break;
                }
                case CMD_I2C_WRITE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("i2c_write");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_I2C_READ: {
                    // Contract (responses.ts I2cReadResult): { bus, address, data: string[] }
                    // of hex bytes — matching i2c_scan / spi / uart read results.
                    response["type"] = picojson::value("i2c_read_result");
                    payload["bus"] = picojson::value((double)resp.data.i2c_read.bus);
                    char addr[8];
                    snprintf(addr, sizeof(addr), "0x%02X", resp.data.i2c_read.address);
                    payload["address"] = picojson::value(addr);
                    picojson::array data_arr;
                    for (size_t i = 0; i < resp.data.i2c_read.data_len; i++) {
                        char hex[8];
                        snprintf(hex, sizeof(hex), "0x%02X", resp.data.i2c_read.data[i]);
                        data_arr.push_back(picojson::value(hex));
                    }
                    payload["data"] = picojson::value(data_arr);
                    break;
                }
                case CMD_GET_TEMPERATURE: {
                    response["type"] = picojson::value("temperature_result");
                    payload["celsius"] = picojson::value((double)resp.data.temperature.celsius);
                    break;
                }
                case CMD_ONEWIRE_SEARCH: {
                    response["type"] = picojson::value("onewire_search_result");
                    payload["pin"] = picojson::value((double)resp.data.onewire_search.pin);
                    picojson::array roms;
                    for (uint8_t i = 0; i < resp.data.onewire_search.count && i < MAX_ONEWIRE_ROMS; i++) {
                        char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_search.roms[i][b]);
                        }
                        roms.push_back(picojson::value(rom_hex));
                    }
                    payload["roms"] = picojson::value(roms);
                    break;
                }
                case CMD_ONEWIRE_READ_TEMP: {
                    response["type"] = picojson::value("onewire_temp_result");
                    payload["pin"] = picojson::value((double)resp.data.onewire_temp.pin);
                    // Skip ROM reads report an empty rom, per responses.ts.
                    char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                    if (resp.data.onewire_temp.has_rom) {
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_temp.rom[b]);
                        }
                    }
                    payload["rom"] = picojson::value(rom_hex);
                    payload["celsius"] = picojson::value((double)resp.data.onewire_temp.celsius);
                    break;
                }
                case CMD_COUNTER_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("counter_configure");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_COUNTER_READ: {
                    response["type"] = picojson::value("counter_read_result");
                    payload["pin"] = picojson::value((double)resp.data.counter.pin);
                    payload["count"] = picojson::value((double)resp.data.counter.count);
                    payload["elapsed_ms"] = picojson::value((double)resp.data.counter.elapsed_ms);
                    break;
                }
                case CMD_DHT_READ: {
                    response["type"] = picojson::value("dht_read_result");
                    payload["pin"] = picojson::value((double)resp.data.dht.pin);
                    payload["celsius"] = picojson::value((double)resp.data.dht.celsius);
                    payload["humidity_pct"] = picojson::value((double)resp.data.dht.humidity_pct);
                    break;
                }
                case CMD_FAILSAFE_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("configure_failsafe");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_RULES_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("configure_local_rules");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_WATCHDOG_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("watchdog_configure");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_WATCHDOG_FEED: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("watchdog_feed");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_SPI_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("spi_configure");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_SPI_TRANSFER: {
                    response["type"] = picojson::value("spi_transfer_result");
                    picojson::array data_arr;
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex[8];
                        snprintf(hex, sizeof(hex), "0x%02X", resp.data.spi.data[i]);
                        data_arr.push_back(picojson::value(hex));
                    }
                    payload["data"] = picojson::value(data_arr);
                    payload["length"] = picojson::value((double)resp.data.spi.data_len);
                    break;
                }
                case CMD_SPI_WRITE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("spi_write");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_SPI_READ: {
                    response["type"] = picojson::value("spi_read_result");
                    picojson::array data_arr;
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex[8];
                        snprintf(hex, sizeof(hex), "0x%02X", resp.data.spi.data[i]);
                        data_arr.push_back(picojson::value(hex));
                    }
                    payload["data"] = picojson::value(data_arr);
                    payload["length"] = picojson::value((double)resp.data.spi.data_len);
                    break;
                }
                case CMD_UART_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("uart_configure");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_UART_WRITE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("uart_write");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_OFFLINE_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("configure_offline_readings");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_UART_LISTEN: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("uart_listen");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_UART_READ: {
                    response["type"] = picojson::value("uart_read_result");
                    picojson::array data_arr;
                    for (size_t i = 0; i < resp.data.uart_read.data_len; i++) {
                        char hex[8];
                        snprintf(hex, sizeof(hex), "0x%02X", resp.data.uart_read.data[i]);
                        data_arr.push_back(picojson::value(hex));
                    }
                    payload["data"] = picojson::value(data_arr);
                    payload["bytes_read"] = picojson::value((double)resp.data.uart_read.data_len);
                    break;
                }
                case CMD_PIO_WS2812_CONFIGURE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("pio_ws2812_configure");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_PIO_WS2812_UPDATE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("pio_ws2812_update");
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_DISPLAY_UPDATE: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("display_update");
                    payload["controller"] = picojson::value(resp.data.display.controller ? resp.data.display.controller : "ssd1306");
                    payload["width"] = picojson::value((double)resp.data.display.width);
                    payload["height"] = picojson::value((double)resp.data.display.height);
                    payload["segments_count"] = picojson::value((double)resp.data.display.segments_count);
                    payload["bytes_written"] = picojson::value((double)resp.data.display.bytes_written);
                    payload["status"] = picojson::value("success");
                    break;
                }
                case CMD_REBOOT: {
                    response["type"] = picojson::value("command_ack");
                    payload["command"] = picojson::value("reboot");
                    payload["status"] = picojson::value("rebooting");
                    break;
                }
                default: {
                    response["type"] = picojson::value("command_ack");
                    payload["status"] = picojson::value("success");
                    break;
                }
            }
        }

        response["payload"] = picojson::value(payload);
        if (!msg_id.empty()) {
            response["id"] = picojson::value(msg_id);
        }

        std::string json = picojson::value(response).serialize();
        ws_send_response(json.c_str());

        // Handle reboot after sending response
        if (resp.original_cmd == CMD_REBOOT && resp.status == RESPONSE_SUCCESS) {
            sleep_ms(100);  // Give time to send the response
            watchdog_hw->scratch[0] = DEVICESDK_REBOOT_SCRATCH_MAGIC;
            watchdog_reboot(0, 0, 0);
        }
    }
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

// WIFI Credentials - taken from environment variables
const char WIFI_SSID[] = DEVICESDK_WIFI_SSID;
const char WIFI_PASSWORD[] = DEVICESDK_WIFI_PASSWORD;
const char WEBSOCKET_TOKEN[] = DEVICESDK_API_TOKEN;
const char API_HOST[] = DEVICESDK_API_HOST;
const char PROJECT_ID[] = DEVICESDK_PROJECT_ID;
const char DEVICE_ID[] = DEVICESDK_DEVICE_ID;
const char TRANSPORT[] = DEVICESDK_TRANSPORT;
static char device_id[sizeof(DEVICE_ID)];

static void sanitize_credential(const char* src, size_t src_len, char* dest, size_t dest_size) {
    size_t out = 0;
    for (size_t i = 0; i < src_len && (out + 1) < dest_size; ++i) {
        if (src[i] != '\0') {
            dest[out++] = src[i];
        }
    }
    dest[out] = '\0';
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

// Build a DHCP hostname from the patched device slug. Sanitize defensively and
// cap the length so the router's client list shows a readable name.
static void build_dhcp_hostname(char *out, size_t out_size) {
    size_t o = 0;
    for (size_t i = 0; device_id[i] != '\0' && o + 1 < out_size; ++i) {
        char ch = device_id[i];
        if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
            out[o++] = ch;
        }
    }
    while (o > 0 && out[o - 1] == '-') {
        o--;
    }
    out[o] = '\0';
    if (o == 0) {
        snprintf(out, out_size, "devicesdk");
    }
}

int main() {
    stdio_init_all();

    if (cyw43_arch_init()) {
        // Can't blink on error - CYW43 not initialized
        while(1) { sleep_ms(1000); } // Halt
    }

    blink(1); // 1. Boot blink (CYW43 must be initialized first for LED control)

    cyw43_arch_enable_sta_mode();
    // With the radio asleep between messages, commands and events arrive late.
    cyw43_wifi_pm(&cyw43_state, CYW43_NONE_PM);

    char wifi_ssid[sizeof(WIFI_SSID)] = {};
    char wifi_password[sizeof(WIFI_PASSWORD)] = {};
    char api_host[sizeof(API_HOST)] = {};
    char project_id[sizeof(PROJECT_ID)] = {};
    char transport[sizeof(TRANSPORT)] = {};
    sanitize_credential(WIFI_SSID, sizeof(WIFI_SSID), wifi_ssid, sizeof(wifi_ssid));
    sanitize_credential(WIFI_PASSWORD, sizeof(WIFI_PASSWORD), wifi_password, sizeof(wifi_password));
    sanitize_credential(API_HOST, sizeof(API_HOST), api_host, sizeof(api_host));
    sanitize_credential(PROJECT_ID, sizeof(PROJECT_ID), project_id, sizeof(project_id));
    sanitize_credential(DEVICE_ID, sizeof(DEVICE_ID), device_id, sizeof(device_id));
    sanitize_credential(TRANSPORT, sizeof(TRANSPORT), transport, sizeof(transport));

    // Advertise a DHCP hostname from the patched device slug so the router's
    // client list shows a readable name instead of the generic default.
    // lwIP's netif_set_hostname only stores the pointer, so keep the buffer
    // alive for the program lifetime (main's stack frame never returns).
    char dhcp_hostname[32];
    build_dhcp_hostname(dhcp_hostname, sizeof(dhcp_hostname));
    cyw43_arch_lwip_begin();
    netif_set_hostname(&cyw43_state.netif[0], dhcp_hostname);
    cyw43_arch_lwip_end();
    printf("[Main] DHCP hostname: %s\n", dhcp_hostname);

    // Initialize inter-core queues BEFORE launching Core 1
    queue_init(&g_command_queue, sizeof(worker_command_t), 8);
    queue_init(&g_response_queue, sizeof(worker_response_t), 16);
    queue_init(&g_gpio_notification_queue, sizeof(gpio_notification_t), 32);
    uart_listen_init();

    // Initialize shared buffers
    shared_buffers_init();

    // Initialize Core 1 worker state
    saved_config_init(project_id, device_id);
    core1_worker_init();

    // Before the Wi-Fi: the local rules work without it.
    flash_safe_execute_core_init();
    rule_engine_init();
    input_watch_start();

    // Launch Core 1 worker
    multicore_launch_core1(core1_entry);

    // Retry the initial association with exponential backoff instead of
    // halting: a router that is still booting after a power cut should not
    // brick the device until someone re-plugs it.
    uint32_t boot_wifi_attempt = 0;
    while (cyw43_arch_wifi_connect_timeout_ms(wifi_ssid, wifi_password, CYW43_AUTH_WPA2_AES_PSK, 30000)) {
        uint32_t delay_ms = wifi_backoff_delay_ms(boot_wifi_attempt, get_rand_32());
        printf("[Main] WiFi connect failed (attempt %lu), retrying in %lu ms\n",
               (unsigned long)boot_wifi_attempt, (unsigned long)delay_ms);
        sleep_ms(delay_ms);
        boot_wifi_attempt++;
    }
    blink(2); // 2. Wi-Fi connected blink
    {
        int32_t rssi = 0;
        cyw43_wifi_get_rssi(&cyw43_state, &rssi);
        printf("[Main] connected to %s, IP %s, RSSI %d dBm\n",
               wifi_ssid, ip4addr_ntoa(netif_ip4_addr(&cyw43_state.netif[0])), rssi);
    }

    // Static: the client owns the 4.6 KB rx buffer, which must not sit on the
    // 8 KB main stack.
    static WebsocketClient client;
    g_client = &client;
    const uint16_t mqtt_port = mqtt_port_of(transport);
    if (mqtt_port) client.use_mqtt(mqtt_port, project_id, device_id);

    bool initial_message_sent = false;
    bool was_connected = false;
    bool rate_limit_logged = false;
    bool attempt_in_flight = false;
    uint32_t ws_retry_count = 0;
    uint32_t auth_failures = 0;
    uint32_t last_ping_time = 0;
    uint32_t last_ws_ping_time = 0;
    uint32_t next_attempt_at = 0;
    uint32_t connected_since = 0;
    uint32_t wifi_retry_count = 0;
    uint32_t last_wifi_reconnect_at = 0;

    websocket_handler_init(ws_send_response, nullptr);

    char ws_path[256];
    snprintf(ws_path, sizeof(ws_path), "/v1/projects/%s/devices/%s/connect/websocket", project_id, device_id);

    // Default-on watchdog: if the main loop ever stops feeding it (lwIP/TLS
    // deadlock, runaway blocking call) the board reboots and the handshake
    // telemetry reports "watchdog" as the reset reason.
    watchdog_enable(MAIN_WATCHDOG_TIMEOUT_MS, true);

    client.connect(api_host, ws_path, WEBSOCKET_TOKEN);
    attempt_in_flight = true;
    next_attempt_at = to_ms_since_boot(get_absolute_time());

    while (true) {
        watchdog_update();

        // WiFi link monitoring with exponential backoff reconnect. The initial
        // connect above is synchronous; this handles the link dropping later.
        int link_status = cyw43_wifi_link_status(&cyw43_state, CYW43_ITF_STA);
        if (link_status == CYW43_LINK_UP) {
            wifi_retry_count = 0;
            last_wifi_reconnect_at = 0;
        } else if (link_status == CYW43_LINK_DOWN || link_status == CYW43_LINK_FAIL ||
                   link_status == CYW43_LINK_BADAUTH || link_status == CYW43_LINK_NONET) {
            uint32_t now = to_ms_since_boot(get_absolute_time());
            if (last_wifi_reconnect_at == 0) {
                last_wifi_reconnect_at = now;  // mark when the link was first seen down
            }
            uint32_t down_ms = now - last_wifi_reconnect_at;
            uint32_t delay_ms = wifi_backoff_delay_ms(wifi_retry_count, get_rand_32());
            if (down_ms >= delay_ms) {
                printf("[Main] wifi link lost (status=%d), retrying after %lu ms down (attempt %lu)\n",
                       link_status, (unsigned long)down_ms, (unsigned long)wifi_retry_count);
                last_wifi_reconnect_at = now;
                // 3 s is comfortably inside the 8 s watchdog period even if
                // the call itself overruns slightly.
                cyw43_arch_wifi_connect_timeout_ms(wifi_ssid, wifi_password, CYW43_AUTH_WPA2_AES_PSK, 3000);
                wifi_retry_count++;
                // The blocking connect can take up to 3 s; feed before the
                // next loop iteration instead of waiting for the reboot.
                watchdog_update();
            }
        }
        // CYW43_LINK_JOIN / CYW43_LINK_NOIP: association or DHCP in progress; wait.
        cyw43_arch_poll();
        client.poll(); // Poll for WebSocket events

        // Process raw WS messages (parsed here, off the recv callback)
        process_ws_messages(client);

        // Process responses from Core 1
        process_worker_responses();

        // Process GPIO notifications from Core 1
        process_gpio_notifications();
        process_uart_data();
        process_offline_readings();

        uint32_t now = to_ms_since_boot(get_absolute_time());
        core1_set_connected(client.is_connected());

        if (client.is_connected()) {
            if (!was_connected) {
                was_connected = true;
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
                std::string conn_msg = devicesdk_build_connected_message(
                    DEVICESDK_FIRMWARE_VERSION, DEVICESDK_DEVICE_TYPE, &telemetry);
                client.send_text(conn_msg.c_str());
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

            if (!attempt_in_flight &&
                cyw43_wifi_link_status(&cyw43_state, CYW43_ITF_STA) == CYW43_LINK_UP &&
                (int32_t)(now - next_attempt_at) >= 0) {
                // Reset per-attempt state before reconnecting.
                client.rate_limit_retry_after_ms = 0;
                client.last_close_code = 0;
                client.last_http_status = 0;
                rate_limit_logged = false;

                client.close_connection();
                if (client.connect(api_host, ws_path, WEBSOCKET_TOKEN)) {
                    attempt_in_flight = true;
                    // Blink twice to indicate reconnection attempt
                    blink(2);
                } else {
                    next_attempt_at = now + 1000;
                }
            }
        }

        watchdog_update();
        sleep_ms(1);
    }
}
