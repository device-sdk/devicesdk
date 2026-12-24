#include <stdio.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_log.h"
#include "nvs_flash.h"
#include "esp_websocket_client.h"
#include "esp_random.h"
#include "esp_http_client.h"
#include "esp_ota_ops.h"
#include "esp_app_desc.h"
#include "mbedtls/sha256.h"
#include "esp_timer.h"
#include "esp_heap_caps.h"
#include "cJSON.h"

#include "hal.h"
#include "config.h"
#include "config_seed.h"
#include "config_store.h"
#include "display.h"
#include "ws_frame_tail.h"
#include "ws_rx_frame.h"
#include "ws_rx_state.h"
#include "ws_json_guard.h"
#include "ws_rate_limit.h"
#include "ws_reconnect.h"
#include "websocket_handler.h"
#include "device_capabilities.h"
#include "build_seq.h"
#include "sha256.h"
#include "ota_canonical.h"
#include "trust_store.h"
#include "boot_reason.h"
#include "heap_guard_policy.h"
#include "heap_guard_state.h"
#include "command_queue.h"
#include "response_queue.h"
#include "shared_buffers.h"
#include "worker_task.h"
#include "backoff.h"
#include "wifi_portal.h"

// Device type reported in the device_connected handshake. Derived from the IDF
// target macros (sdkconfig.h is included above).
#if defined(CONFIG_IDF_TARGET_ESP32C3)
#define DEVICESDK_DEVICE_TYPE "esp32c3"
#elif defined(CONFIG_IDF_TARGET_ESP32C61)
#define DEVICESDK_DEVICE_TYPE "esp32c61"
#else
#define DEVICESDK_DEVICE_TYPE "esp32"
#endif

// The worker task is pinned to the last available core: APP_CPU on the
// dual-core ESP32, core 0 on single-core parts (ESP32-C3/C61). Do NOT hardcode
// a core here - xTaskCreatePinnedToCore asserts at runtime on an out-of-range
// core ID when configNUMBER_OF_CORES == 1 (ESP-IDF 5.5,
// freertos_tasks_c_additions.h:163), which crashed single-core targets on
// every boot. This static assert turns a regression into a compile error on
// the single-core CI builds instead of a runtime crash loop on hardware.
#define DEVICESDK_WORKER_CORE (configNUM_CORES - 1)
_Static_assert(DEVICESDK_WORKER_CORE >= 0 && DEVICESDK_WORKER_CORE < configNUM_CORES,
               "worker task core ID out of range on this target");

// Test-only OTA rollback fault injection (Kconfig, default n). These flags are
// only supported on the ESP32-C61 bench target and must never be enabled in
// release/CI builds (check-sdkconfig.py fails if any is active).
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID) || \
    defined(CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG)
#if !defined(CONFIG_IDF_TARGET_ESP32C61)
#error "DEVICESDK_FAULT_INJECT_* is only supported on ESP32-C61 test builds"
#endif
#endif

static const char *TAG = "DeviceSDK";

// Strip null padding from binary-patched credentials (matching Pico main.cpp:186-194)
static void sanitize_credential(const char* src, size_t src_len, char* dest, size_t dest_size) {
    size_t out = 0;
    for (size_t i = 0; i < src_len && (out + 1) < dest_size; ++i) {
        if (src[i] != '\0') {
            dest[out++] = src[i];
        }
    }
    dest[out] = '\0';
}

// Raw credential arrays (may contain null padding from binary patching)
static const char RAW_SSID[] = DEVICESDK_WIFI_SSID;
static const char RAW_PASSWORD[] = DEVICESDK_WIFI_PASSWORD;
static const char RAW_TOKEN[] = DEVICESDK_API_TOKEN;
static const char RAW_HOST[] = DEVICESDK_API_HOST;
static const char RAW_PROJECT_ID[] = DEVICESDK_PROJECT_ID;
static const char RAW_DEVICE_ID[] = DEVICESDK_DEVICE_ID;
static const char CFG_MARKER[] = DEVICESDK_CFG_MARKER;

// Sanitized credential buffers
static char wifi_ssid[sizeof(RAW_SSID)];
static char wifi_password[sizeof(RAW_PASSWORD)];
static char api_token[sizeof(RAW_TOKEN)];
static char api_host[sizeof(RAW_HOST)];
static char project_id[sizeof(RAW_PROJECT_ID)];
static char device_id[sizeof(RAW_DEVICE_ID)];

static EventGroupHandle_t wifi_event_group;
static const int WIFI_CONNECTED_BIT = BIT0;
static const int WIFI_FAIL_BIT = BIT1;

static bool s_ota_pending_verify = false;
static void ota_handle_begin(cJSON *payload);
static void ota_handle_commit(cJSON *payload);
static bool heap_guard(devicesdk_heap_stage_t stage);
static void heap_guard_reset(void);
static void heap_guard_note_connect_failure(void);
static esp_websocket_client_handle_t ws_client = NULL;
// Pinned-CA TLS (plans/017 P4): PEM bundle built from the trust store in RAM.
static char *s_ca_pem = NULL;
static size_t s_ca_pem_len = 0;
static bool s_use_tls = true;
static volatile uint32_t last_ping_time = 0;
static volatile bool ws_connected = false;
static esp_timer_handle_t wifi_reconnect_timer = NULL;
static uint32_t wifi_retry_count = 0;
static volatile int wifi_last_failure = 0;
// Set when this image has real credentials (patched, or loaded from NVS).
static bool s_config_valid = false;
// How long the known network has to answer after boot before the setup portal
// opens. A router that restarts together with the device needs longer; the
// station keeps trying while the portal is open.
#define WIFI_PORTAL_AFTER_MS 60000
// Slower retries while the portal is open: every attempt scans all channels
// and interrupts the device's own network.
#define WIFI_PORTAL_RETRY_MS 20000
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

// Global queues for inter-task communication
QueueHandle_t cmd_queue;
QueueHandle_t response_queue;
QueueHandle_t gpio_notification_queue;

// Diagnostics: handles for the stack high-water marks in the heartbeat log.
static TaskHandle_t s_ws_task_handle = NULL;
static TaskHandle_t s_worker_task_handle = NULL;

// Set by devicesdk_on_user_command() (websocket_handler.c) once the first
// supported command arrives: decorative LED/OLED feedback stops then.
void devicesdk_on_user_command(void) {
    if (ws_user_commands_seen) return;
    ws_user_commands_seen = true;
    display_boot_owned_by_user();
}

// Counters for the diagnostic heartbeat (Kconfig, off by default).
static uint32_t s_ws_oversize_drops = 0;
static uint32_t s_ws_out_of_order_drops = 0;

// Boot diagnostics for the handshake telemetry (see boot_reason.h).
static char s_reset_reason[24] = "unknown";

#if CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S > 0
// Periodic heap/stack/connection snapshot for long reliability soaks. Off by
// default (Kconfig); enable it for diagnostic builds only. No secrets here:
// sizes, counters and the reset reason only.
static void heartbeat_cb(void *arg) {
    (void)arg;
    uint32_t stack_ws = s_ws_task_handle ? (uint32_t)uxTaskGetStackHighWaterMark(s_ws_task_handle) : 0;
    uint32_t stack_worker = s_worker_task_handle ? (uint32_t)uxTaskGetStackHighWaterMark(s_worker_task_handle) : 0;
    ESP_LOGI("Heartbeat",
             "up=%llds free=%u min_free=%u largest=%u rx_over=%lu rx_ooo=%lu "
             "resp_drop=%lu ws_conn=%d ws_retry=%lu auth_fail=%d "
             "ws_stack_free=%lu worker_stack_free=%lu",
             (long long)(esp_timer_get_time() / 1000000),
             (unsigned)esp_get_free_heap_size(),
             (unsigned)esp_get_minimum_free_heap_size(),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT),
             (unsigned long)s_ws_oversize_drops,
             (unsigned long)s_ws_out_of_order_drops,
             (unsigned long)worker_response_queue_drops(),
             (int)ws_connected,
             (unsigned long)s_reconnect.retries,
             ws_auth_failure_count,
             (unsigned long)stack_ws,
             (unsigned long)stack_worker);
}
#endif

// The server serialises commands as `{...command, id}`, so the id is the last
// field: by the time an oversize frame is detected it has not arrived yet.
// While dropping, the tail of the frame is retained; when the final chunk
// arrives, the last `"id"` is extracted and answered with a command_error so
// the server's pending command resolves instead of timing out.
void devicesdk_ws_send_error(const char *message_id, const char *error);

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

static void ws_send_text(const char *text) {
    if (ws_client && ws_connected) {
        // Bounded timeout so a backed-up TX path can't stall the websocket
        // task (pings, reconnect logic) indefinitely.
        int ret = esp_websocket_client_send_text(ws_client, text, strlen(text), 2000 / portTICK_PERIOD_MS);
        if (ret < 0) {
            ESP_LOGE(TAG, "Failed to send WS message (ret=%d)", ret);
        }
    }
}

// Builds and sends a `command_error` frame, used by websocket_handler.c for
// messages that fail to parse so the caller gets the error instead of a 5 s
// timeout. `message_id` may be empty.
void devicesdk_ws_send_error(const char *message_id, const char *error) {
    cJSON *response = cJSON_CreateObject();
    cJSON *payload_obj = cJSON_CreateObject();
    cJSON_AddStringToObject(response, "type", "command_error");
    cJSON_AddStringToObject(payload_obj, "error", error);
    cJSON_AddItemToObject(response, "payload", payload_obj);
    if (message_id[0] != '\0') {
        cJSON_AddStringToObject(response, "id", message_id);
    }
    char *json_str = cJSON_PrintUnformatted(response);
    cJSON_Delete(response);
    if (json_str) {
        ws_send_text(json_str);
        free(json_str);
    }
}

static void process_worker_responses(void) {
    worker_response_t resp;

    while (xQueueReceive(response_queue, &resp, 0) == pdTRUE) {
        cJSON *response = cJSON_CreateObject();
        cJSON *payload_obj = cJSON_CreateObject();

        if (resp.status == RESPONSE_ERROR) {
            cJSON_AddStringToObject(response, "type", "command_error");
            cJSON_AddStringToObject(payload_obj, "error", resp.error_msg);
        } else {
            switch (resp.original_cmd) {
                case CMD_GPIO_SET:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "set_gpio_state");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_GPIO_GET_DIGITAL:
                    cJSON_AddStringToObject(response, "type", "pin_state_update");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "mode", "digital");
                    cJSON_AddStringToObject(payload_obj, "value", resp.data.gpio.digital_value ? "high" : "low");
                    break;

                case CMD_GPIO_GET_ANALOG:
                    cJSON_AddStringToObject(response, "type", "pin_state_update");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "mode", "analog");
                    cJSON_AddNumberToObject(payload_obj, "value", resp.data.gpio.analog_value);
                    break;

                case CMD_GPIO_CONFIGURE_INPUT:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_gpio_input_monitoring");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "monitoring_enabled");
                    break;

                case CMD_GPIO_DISABLE_MONITORING:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "configure_gpio_input_monitoring");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.gpio.pin);
                    cJSON_AddStringToObject(payload_obj, "status", "monitoring_disabled");
                    break;

                case CMD_PWM_SET:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "set_pwm_state");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "i2c_configure");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_configure.bus);
                    cJSON_AddNumberToObject(payload_obj, "sda_pin", resp.data.i2c_configure.sda_pin);
                    cJSON_AddNumberToObject(payload_obj, "scl_pin", resp.data.i2c_configure.scl_pin);
                    cJSON_AddNumberToObject(payload_obj, "frequency", resp.data.i2c_configure.frequency);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_SCAN: {
                    // Contract (responses.ts I2cScanResult) is { bus, addresses_found: string[] },
                    // matching the Pico firmware. The old "devices"/"count" shape was never read.
                    cJSON_AddStringToObject(response, "type", "i2c_scan_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_scan.bus);
                    cJSON *addresses_found = cJSON_CreateArray();
                    for (uint8_t i = 0; i < resp.data.i2c_scan.count; i++) {
                        char addr_str[8];
                        snprintf(addr_str, sizeof(addr_str), "0x%02X", resp.data.i2c_scan.addresses[i]);
                        cJSON_AddItemToArray(addresses_found, cJSON_CreateString(addr_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "addresses_found", addresses_found);
                    break;
                }

                case CMD_I2C_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "i2c_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_I2C_READ: {
                    // Contract (responses.ts I2cReadResult) is { bus, address, data: string[] }
                    // of hex bytes, matching the Pico firmware and the spi/uart read results
                    // below. The old base64 string + "length" shape was never read correctly.
                    cJSON_AddStringToObject(response, "type", "i2c_read_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.i2c_read.bus);
                    char addr_str[8];
                    snprintf(addr_str, sizeof(addr_str), "0x%02X", resp.data.i2c_read.address);
                    cJSON_AddStringToObject(payload_obj, "address", addr_str);
                    cJSON *i2c_read_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.i2c_read.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.i2c_read.data[i]);
                        cJSON_AddItemToArray(i2c_read_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", i2c_read_data);
                    break;
                }

                case CMD_GET_TEMPERATURE:
                    cJSON_AddStringToObject(response, "type", "temperature_result");
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.temperature.celsius);
                    break;

                case CMD_WATCHDOG_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "watchdog_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_WATCHDOG_FEED:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "watchdog_feed");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "spi_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_TRANSFER: {
                    cJSON_AddStringToObject(response, "type", "spi_transfer_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.spi.bus);
                    cJSON *spi_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.spi.data[i]);
                        cJSON_AddItemToArray(spi_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", spi_data);
                    break;
                }

                case CMD_SPI_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "spi_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_SPI_READ: {
                    cJSON_AddStringToObject(response, "type", "spi_read_result");
                    cJSON_AddNumberToObject(payload_obj, "bus", resp.data.spi.bus);
                    cJSON *spi_read_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.spi.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.spi.data[i]);
                        cJSON_AddItemToArray(spi_read_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", spi_read_data);
                    break;
                }

                case CMD_UART_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "uart_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_UART_WRITE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "uart_write");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_UART_READ: {
                    cJSON_AddStringToObject(response, "type", "uart_read_result");
                    cJSON_AddNumberToObject(payload_obj, "port", resp.data.uart_read.port);
                    cJSON *uart_data = cJSON_CreateArray();
                    for (size_t i = 0; i < resp.data.uart_read.data_len; i++) {
                        char hex_str[8];
                        snprintf(hex_str, sizeof(hex_str), "0x%02X", resp.data.uart_read.data[i]);
                        cJSON_AddItemToArray(uart_data, cJSON_CreateString(hex_str));
                    }
                    cJSON_AddItemToObject(payload_obj, "data", uart_data);
                    cJSON_AddNumberToObject(payload_obj, "bytes_read", resp.data.uart_read.data_len);
                    break;
                }

                case CMD_ONEWIRE_SEARCH: {
                    cJSON_AddStringToObject(response, "type", "onewire_search_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.onewire_search.pin);
                    cJSON *roms = cJSON_CreateArray();
                    for (uint8_t i = 0; i < resp.data.onewire_search.count && i < MAX_ONEWIRE_ROMS; i++) {
                        char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_search.roms[i][b]);
                        }
                        cJSON_AddItemToArray(roms, cJSON_CreateString(rom_hex));
                    }
                    cJSON_AddItemToObject(payload_obj, "roms", roms);
                    break;
                }

                case CMD_ONEWIRE_READ_TEMP: {
                    cJSON_AddStringToObject(response, "type", "onewire_temp_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.onewire_temp.pin);
                    // Skip ROM reads report an empty rom, per responses.ts.
                    char rom_hex[ONEWIRE_ROM_LEN * 2 + 1] = {0};
                    if (resp.data.onewire_temp.has_rom) {
                        for (int b = 0; b < ONEWIRE_ROM_LEN; b++) {
                            snprintf(&rom_hex[b * 2], 3, "%02X", resp.data.onewire_temp.rom[b]);
                        }
                    }
                    cJSON_AddStringToObject(payload_obj, "rom", rom_hex);
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.onewire_temp.celsius);
                    break;
                }

                case CMD_DHT_READ:
                    cJSON_AddStringToObject(response, "type", "dht_read_result");
                    cJSON_AddNumberToObject(payload_obj, "pin", resp.data.dht.pin);
                    cJSON_AddNumberToObject(payload_obj, "celsius", resp.data.dht.celsius);
                    cJSON_AddNumberToObject(payload_obj, "humidity_pct", resp.data.dht.humidity_pct);
                    break;

                case CMD_DISPLAY_UPDATE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "display_update");
                    cJSON_AddStringToObject(payload_obj, "controller",
                        resp.data.display.controller ? resp.data.display.controller : "ssd1306");
                    cJSON_AddNumberToObject(payload_obj, "width", resp.data.display.width);
                    cJSON_AddNumberToObject(payload_obj, "height", resp.data.display.height);
                    cJSON_AddNumberToObject(payload_obj, "segments_count", resp.data.display.segments_count);
                    cJSON_AddNumberToObject(payload_obj, "bytes_written", resp.data.display.bytes_written);
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_LED_STRIP_CONFIGURE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "pio_ws2812_configure");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_LED_STRIP_UPDATE:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "pio_ws2812_update");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;

                case CMD_REBOOT:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "command", "reboot");
                    cJSON_AddStringToObject(payload_obj, "status", "rebooting");
                    break;

                default:
                    cJSON_AddStringToObject(response, "type", "command_ack");
                    cJSON_AddStringToObject(payload_obj, "status", "success");
                    break;
            }
        }

        cJSON_AddItemToObject(response, "payload", payload_obj);

        if (resp.message_id[0] != '\0') {
            cJSON_AddStringToObject(response, "id", resp.message_id);
        }

        char *json_str = cJSON_PrintUnformatted(response);
        if (json_str) {
            ws_send_text(json_str);
            free(json_str);
        }
        cJSON_Delete(response);

        // Handle reboot after sending response
        if (resp.original_cmd == CMD_REBOOT && resp.status == RESPONSE_SUCCESS) {
            vTaskDelay(100 / portTICK_PERIOD_MS);
            devicesdk_hal_reboot();
        }
    }
}

static void process_gpio_notifications(void) {
    gpio_notification_t notification;

    while (xQueueReceive(gpio_notification_queue, &notification, 0) == pdTRUE) {
        cJSON *msg = cJSON_CreateObject();
        cJSON *payload_obj = cJSON_CreateObject();

        cJSON_AddStringToObject(msg, "type", "gpio_state_changed");
        cJSON_AddNumberToObject(payload_obj, "pin", notification.pin);
        cJSON_AddStringToObject(payload_obj, "state", notification.state ? "high" : "low");
        cJSON_AddItemToObject(msg, "payload", payload_obj);

        char *json_str = cJSON_PrintUnformatted(msg);
        if (json_str) {
            ws_send_text(json_str);
            free(json_str);
        }
        cJSON_Delete(msg);
    }
}

// One-shot esp_timer callback that performs the actual WiFi reconnect. The
// DISCONNECTED handler schedules this instead of calling esp_wifi_connect()
// directly so the WiFi event-loop task is never blocked by a retry delay.
static void wifi_reconnect_timer_cb(void *arg) {
    if (wifi_portal_has_client()) {
        esp_timer_start_once(wifi_reconnect_timer, (uint64_t)WIFI_PORTAL_RETRY_MS * 1000);
        return;
    }
    ESP_LOGI(TAG, "retrying wifi connection (attempt %lu)",
             (unsigned long)wifi_retry_count);
    esp_wifi_connect();
}

// Shared teardown for every way the WebSocket link can drop (DISCONNECTED,
// CLOSED). Must run in the WS client event task: it only sets flags, never
// calls stop()/start() (the client forbids those from its own event handler).
static void handle_ws_link_down(const char *why, ws_link_event_t event) {
    ESP_LOGI(TAG, "WebSocket link down (%s)", why);
    ws_connected = false;
    heap_guard_note_connect_failure();
    ws_rx_state_reset(&s_ws_rx);
    // The panel swap and the blink run from websocket_task: doing I2C/GPIO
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

// Exponential backoff lives in backoff.c; `esp_random()` is supplied by the
// caller so the pure math is host-testable.
static void event_handler(void* arg, esp_event_base_t event_base,
                          int32_t event_id, void* event_data) {
    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) {
        if (wifi_ssid[0]) esp_wifi_connect();
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        xEventGroupClearBits(wifi_event_group, WIFI_CONNECTED_BIT);
        xEventGroupSetBits(wifi_event_group, WIFI_FAIL_BIT);
        wifi_event_sta_disconnected_t *disconn = (wifi_event_sta_disconnected_t *)event_data;
        int reason = disconn ? (int)disconn->reason : -1;
        // Leaving on purpose (portal scan) says nothing about the network.
        if (reason != WIFI_REASON_ASSOC_LEAVE) wifi_last_failure = reason;
        if (wifi_ssid[0] == '\0') return;
        uint32_t delay_ms = wifi_backoff_delay_ms(wifi_retry_count, esp_random());
        if (wifi_portal_active() && delay_ms < WIFI_PORTAL_RETRY_MS) {
            delay_ms = WIFI_PORTAL_RETRY_MS;
        }
        ESP_LOGI(TAG, "wifi disconnected, reason=%d, retry in %lums (attempt %lu)",
                 reason, (unsigned long)delay_ms, (unsigned long)(wifi_retry_count + 1));
        if (wifi_reconnect_timer) {
            esp_timer_stop(wifi_reconnect_timer);
            esp_timer_start_once(wifi_reconnect_timer, (uint64_t)delay_ms * 1000);
        }
        wifi_retry_count++;
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t* event = (ip_event_got_ip_t*) event_data;
        ESP_LOGI(TAG, "got ip:" IPSTR, IP2STR(&event->ip_info.ip));
        wifi_ap_record_t ap_info;
        if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
            ESP_LOGI(TAG, "connected to AP \"%.32s\" (channel %u, RSSI %d dBm)",
                     (const char *)ap_info.ssid, ap_info.primary, ap_info.rssi);
        }
        if (wifi_reconnect_timer) {
            esp_timer_stop(wifi_reconnect_timer);
        }
        wifi_retry_count = 0;
        xEventGroupClearBits(wifi_event_group, WIFI_FAIL_BIT);
        xEventGroupSetBits(wifi_event_group, WIFI_CONNECTED_BIT);
    }
}

// Advertise a DHCP hostname derived from the patched device slug so the
// router's client list shows a readable name instead of the Espressif default.
// The slug is validated at creation as [a-z][a-z0-9-]*, but sanitize and cap
// defensively anyway.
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

static bool wifi_is_connected(void) {
    return (xEventGroupGetBits(wifi_event_group) & WIFI_CONNECTED_BIT) != 0;
}

static int wifi_get_last_failure(void) { return wifi_last_failure; }

/** Portal settings go to NVS only; the USB image hash stays, so they win until
 *  a new image is flashed over USB. */
static bool wifi_save_settings(const char *ssid, const char *password, const char *host) {
    nvs_handle_t h;
    if (nvs_open("devcfg", NVS_READWRITE, &h) != ESP_OK) return false;
    const bool ok = nvs_set_str(h, "wifi_ssid", ssid) == ESP_OK &&
                    nvs_set_str(h, "wifi_pass", password) == ESP_OK &&
                    nvs_set_str(h, "api_host", host) == ESP_OK && nvs_commit(h) == ESP_OK;
    nvs_close(h);
    return ok;
}

/** Opens the setup portal when the network does not answer after boot. */
static void wifi_wait_or_setup(void) {
    if (wifi_is_connected() || !s_config_valid) return;
    // A freshly installed OTA image must confirm itself or roll back; the
    // WebSocket task enforces that deadline, so do not hold it up here.
    if (s_ota_pending_verify) return;
    if (wifi_ssid[0]) {
        xEventGroupWaitBits(wifi_event_group, WIFI_CONNECTED_BIT, pdFALSE, pdFALSE,
                            pdMS_TO_TICKS(WIFI_PORTAL_AFTER_MS));
        if (wifi_is_connected()) return;
    }
    display_boot_text("Setup");
    const wifi_portal_config_t portal = {
        .device_id = device_id,
        .token = api_token,
        .ssid = wifi_ssid,
        .host = api_host,
        .connected = wifi_is_connected,
        .last_failure = wifi_get_last_failure,
        .save = wifi_save_settings,
    };
    wifi_portal_run(&portal);
}

static void wifi_init_sta(void) {
    wifi_event_group = xEventGroupCreate();

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_t *sta_netif = esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));

    esp_event_handler_instance_t instance_any_id;
    esp_event_handler_instance_t instance_got_ip;
    ESP_ERROR_CHECK(esp_event_handler_instance_register(WIFI_EVENT,
                                                        ESP_EVENT_ANY_ID,
                                                        &event_handler,
                                                        NULL,
                                                        &instance_any_id));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT,
                                                        IP_EVENT_STA_GOT_IP,
                                                        &event_handler,
                                                        NULL,
                                                        &instance_got_ip));

    // Set the DHCP hostname before starting WiFi so the router's client list
    // shows this device's name instead of the generic "espressif" default.
    char dhcp_hostname[32];
    build_dhcp_hostname(dhcp_hostname, sizeof(dhcp_hostname));
    ESP_ERROR_CHECK(esp_netif_set_hostname(sta_netif, dhcp_hostname));
    ESP_LOGI(TAG, "advertising DHCP hostname %s", dhcp_hostname);

    // One-shot reconnect timer; armed by the DISCONNECTED event handler.
    esp_timer_create_args_t timer_args = {
        .callback = wifi_reconnect_timer_cb,
        .name = "wifi_reconnect",
    };
    ESP_ERROR_CHECK(esp_timer_create(&timer_args, &wifi_reconnect_timer));

    wifi_config_t wifi_config = {
        .sta = {
            .threshold.authmode = wifi_password[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN,
        },
    };
    // Copy sanitized credentials into wifi_config (can't use initializer for variable-length strings)
    strncpy((char *)wifi_config.sta.ssid, wifi_ssid, sizeof(wifi_config.sta.ssid));
    strncpy((char *)wifi_config.sta.password, wifi_password, sizeof(wifi_config.sta.password));

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
    ESP_ERROR_CHECK(esp_wifi_start());

    ESP_LOGI(TAG, "wifi_init_sta finished.");

    if (wifi_ssid[0] == '\0') return;
    EventBits_t bits = xEventGroupWaitBits(wifi_event_group,
            WIFI_CONNECTED_BIT | WIFI_FAIL_BIT,
            pdFALSE,
            pdFALSE,
            30000 / portTICK_PERIOD_MS);

    if (bits & WIFI_CONNECTED_BIT) {
        ESP_LOGI(TAG, "connected to ap SSID:%s", wifi_ssid);
        display_boot_text("WiFi");
        devicesdk_hal_blink_led(2);
    } else if (bits & WIFI_FAIL_BIT) {
        ESP_LOGI(TAG, "Failed to connect to SSID:%s", wifi_ssid);
    } else {
        ESP_LOGI(TAG, "UNEXPECTED EVENT");
    }
}

static volatile bool s_ota_result_pending;
static char s_ota_result_code[64];
static char s_ota_result_nonce[40];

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
            // Panel/blink work is deferred to websocket_task so this task keeps
            // servicing PING/PONG while the display renders.
            ws_display_target = WS_DISPLAY_CONNECTED;
            {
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
                        if (s_ota_result_pending) {
                            char result[320];
                            snprintf(result, sizeof(result),
                                     "{\"type\":\"ota_result\",\"payload\":{\"ok\":false,\"code\":\"%s\",\"version\":\"%s\",\"build\":%u,\"nonce\":\"%s\"}}",
                                     s_ota_result_code, DEVICESDK_FIRMWARE_VERSION,
                                     (unsigned)devicesdk_build_seq_running(),
                                     s_ota_result_nonce);
                            ws_send_text(result);
                            s_ota_result_pending = false;
                        }
                    }
                } else {
                    ESP_LOGE(TAG, "Failed to build device_connected handshake (buffer too small)");
                }
            }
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
                    devicesdk_ws_send_error(id, "Invalid JSON");
                } else {
                    devicesdk_ws_send_error("", "Invalid JSON");
                }
            } else {
                cJSON *type_field = cJSON_GetObjectItem(json, "type");
                if (type_field && cJSON_IsString(type_field) &&
                    strcmp(type_field->valuestring, "ota_begin") == 0) {
                    ota_handle_begin(cJSON_GetObjectItem(json, "payload"));
                } else if (type_field && cJSON_IsString(type_field) &&
                           strcmp(type_field->valuestring, "ota_commit") == 0) {
                    ota_handle_commit(cJSON_GetObjectItem(json, "payload"));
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
            heap_guard_note_connect_failure();
            break;
    }
}

// stop()/start() wrappers. Both must only run from websocket_task: the client
// forbids them inside its own event handler.
static void ws_client_stop(void) {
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

#ifndef CONFIG_DEVICESDK_HEAP_MIN_FREE
#define CONFIG_DEVICESDK_HEAP_MIN_FREE 32000
#endif
#ifndef CONFIG_DEVICESDK_HEAP_MIN_LARGEST
#define CONFIG_DEVICESDK_HEAP_MIN_LARGEST 28000
#endif
#ifndef CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST
#if defined(CONFIG_IDF_TARGET_ESP32C61)
#define CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST 18432
#else
#define CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST 16000
#endif
#endif
#ifndef CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS
#define CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS 3
#endif
#ifndef CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES
#define CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES 3
#endif
#ifndef CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN
#define CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN 10000u
#endif

// Set while the current TLS attempt was admitted by the reduced contiguous
// threshold (written from the WS event/worker tasks). A failed attempt
// increments heap_frag (persisted in NVS); a successful connection resets
// both heap_frag and heap_low.
static volatile bool s_heap_reduced_attempt = false;

static const char *heap_stage_name(devicesdk_heap_stage_t stage) {
    return stage == DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD ? "OTA download"
                                                       : "TLS connect";
}

static uint8_t nvs_heap_counter_get(void *ctx, const char *key) {
    (void)ctx;
    uint8_t value = 0;
    nvs_handle_t handle;
    if (nvs_open("devcfg", NVS_READONLY, &handle) == ESP_OK) {
        (void)nvs_get_u8(handle, key, &value);
        nvs_close(handle);
    }
    return value;
}

static void nvs_heap_counter_set(void *ctx, const char *key, uint8_t value) {
    (void)ctx;
    nvs_handle_t handle;
    if (nvs_open("devcfg", NVS_READWRITE, &handle) != ESP_OK) return;
    (void)nvs_set_u8(handle, key, value);
    (void)nvs_commit(handle);
    nvs_close(handle);
}

static const devicesdk_heap_counters_t s_heap_counters = {
    .ctx = NULL,
    .get = nvs_heap_counter_get,
    .set = nvs_heap_counter_set,
};

static bool heap_guard(devicesdk_heap_stage_t stage) {
    const uint32_t actual_free = esp_get_free_heap_size();
    const uint32_t actual_largest = heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT);
    uint32_t free_heap = actual_free;
    uint32_t largest = actual_largest;
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG)
    // Test-only: force the fragmented TLS-connect window on the first boot
    // (heap_low still 0) so the reduced retry -> low-heap restart path can be
    // exercised without an OTA. The RESTART branch persists heap_low=1 before
    // rebooting, disabling the injection for the recovery boot.
    if (stage == DEVICESDK_HEAP_STAGE_TLS_CONNECT &&
        devicesdk_heap_counter_get(&s_heap_counters, "heap_low") == 0) {
        free_heap = CONFIG_DEVICESDK_HEAP_MIN_FREE +
                    CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN + 1000u;
        largest = CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST + 3072u;
        ESP_LOGW(TAG, "FAULT_INJECT: forcing fragmented heap before TLS connect "
                 "(actual free=%u largest=%u -> free=%u largest=%u)",
                 (unsigned)actual_free, (unsigned)actual_largest,
                 (unsigned)free_heap, (unsigned)largest);
    }
#endif
    devicesdk_heap_guard_input_t in = {
        .stage = stage,
        .free_heap = free_heap,
        .largest = largest,
        .min_free = CONFIG_DEVICESDK_HEAP_MIN_FREE,
        .min_largest = CONFIG_DEVICESDK_HEAP_MIN_LARGEST,
        .ota_min_largest = CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST,
        .tls_free_margin = CONFIG_DEVICESDK_HEAP_FRAG_FREE_MARGIN,
        .max_reduced_failures = CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES,
        .reduced_failures = devicesdk_heap_counter_get(&s_heap_counters, "heap_frag"),
        .heap_low_count = devicesdk_heap_counter_get(&s_heap_counters, "heap_low"),
        .max_low_restarts = CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS,
    };
    const devicesdk_heap_decision_t decision = devicesdk_heap_guard_decide(&in);
    if (decision == DEVICESDK_HEAP_OK) {
        s_heap_reduced_attempt = false;
        return true;
    }
    if (decision == DEVICESDK_HEAP_ALLOW_REDUCED) {
        ESP_LOGW(TAG, "fragmented heap before %s (free=%u largest=%u, "
                 "reduced_try=%u/%u); proceeding with reduced contiguous threshold",
                 heap_stage_name(stage), (unsigned)in.free_heap,
                 (unsigned)in.largest, (unsigned)in.reduced_failures + 1u,
                 (unsigned)in.max_reduced_failures);
        s_heap_reduced_attempt = true;
        return true;
    }

    if (decision == DEVICESDK_HEAP_RESTART) {
        const uint8_t next_low =
            devicesdk_heap_counter_inc(&s_heap_counters, "heap_low");
        ESP_LOGE(TAG, "heap too low before %s (free=%u largest=%u, tries=%u)",
                 heap_stage_name(stage), (unsigned)in.free_heap,
                 (unsigned)in.largest, (unsigned)next_low);
        vTaskDelay(pdMS_TO_TICKS(500));
        esp_restart();
        return false;
    }
    // Degraded mode: after the restart budget, keep trying instead of staying
    // offline forever. Do not increment heap_low on every retry (the guard runs
    // on each automatic reconnect); the retry loop backs off and the heap_low
    // counter plus the heartbeat heap log expose the condition.
    const uint8_t low_count =
        devicesdk_heap_counter_get(&s_heap_counters, "heap_low");
    ESP_LOGW(TAG, "heap still low after %u restarts; attempting %s in degraded mode "
             "(free=%u largest=%u)",
             (unsigned)low_count, heap_stage_name(stage),
             (unsigned)in.free_heap, (unsigned)in.largest);
    s_heap_reduced_attempt = false;
    return true;
}

static void heap_guard_note_connect_failure(void) {
    uint8_t next = 0;
    if (!devicesdk_heap_record_reduced_failure(&s_heap_counters,
                                               &s_heap_reduced_attempt, &next)) {
        return;
    }
    ESP_LOGW(TAG, "TLS connect failed under reduced heap threshold "
             "(consecutive=%u/%u)", (unsigned)next,
             (unsigned)CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES);
}

static void heap_guard_reset(void) {
    devicesdk_heap_counters_reset(&s_heap_counters);
    s_heap_reduced_attempt = false;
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


// ---------------------------------------------------------------- OTA client
// The OTA image is unpatched; config/trust come from NVS. All validation
// happens before set_boot_partition, so a failed download leaves the running
// image untouched.
#define OTA_MAX_MANIFEST 512
#define OTA_MAX_SIG 160
#define OTA_MAX_PATH 192
#define OTA_MAX_NONCE 40
#define OTA_MAX_TARGET 32
#define OTA_MAX_SHA 65

static char s_ota_manifest[OTA_MAX_MANIFEST];
static char s_ota_sig[OTA_MAX_SIG];
static char s_ota_path[OTA_MAX_PATH];
static char s_ota_nonce[OTA_MAX_NONCE];
static char s_ota_target[OTA_MAX_TARGET];
static char s_ota_sha[OTA_MAX_SHA];
static uint32_t s_ota_build = 0;
static uint32_t s_ota_size = 0;
static volatile bool s_ota_begin_pending = false;
static volatile bool s_ota_commit_pending = false;
static uint32_t s_ota_pending_since = 0;
static char s_ota_pending_nonce[OTA_MAX_NONCE];

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool hex_decode(const char *hex, uint8_t *out, size_t cap, size_t *out_len) {
    size_t len = strlen(hex);
    if (len == 0 || (len % 2) != 0 || len / 2 > cap) return false;
    for (size_t i = 0; i < len / 2; i++) {
        int hi = hex_nibble(hex[i * 2]), lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    *out_len = len / 2;
    return true;
}

static void ota_load_pending(void) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    if (running && esp_ota_get_state_partition(running, &state) == ESP_OK &&
        state == ESP_OTA_IMG_PENDING_VERIFY) {
        nvs_handle_t h;
        if (nvs_open("devcfg", NVS_READONLY, &h) == ESP_OK) {
            size_t len = sizeof(s_ota_pending_nonce);
            if (nvs_get_str(h, "ota_nonce", s_ota_pending_nonce, &len) == ESP_OK) {
                s_ota_pending_verify = true;
                s_ota_pending_since = xTaskGetTickCount() * portTICK_PERIOD_MS;
                ESP_LOGI(TAG, "OTA image is PENDING_VERIFY (nonce %s)", s_ota_pending_nonce);
            }
            nvs_close(h);
        }
    }
}

static void ota_log_boot_state(void) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
    esp_err_t state_err = ESP_FAIL;
    if (running) {
        state_err = esp_ota_get_state_partition(running, &state);
    }
    bool can_rollback = esp_ota_check_rollback_is_possible();
    ESP_LOGI(TAG, "OTA boot state: partition=%s state=%d (err=%d) rollback_possible=%d",
             running ? running->label : "none", (int)state, (int)state_err,
             can_rollback ? 1 : 0);
}

static void ota_handle_begin(cJSON *payload) {
    if (s_ota_pending_verify || s_ota_begin_pending) {
        ESP_LOGW(TAG, "ota_begin ignored: another OTA is pending");
        const cJSON *nonce = payload ? cJSON_GetObjectItem(payload, "nonce") : NULL;
        if (cJSON_IsString(nonce)) {
            char result[192];
            snprintf(result, sizeof(result),
                     "{\"type\":\"ota_result\",\"payload\":{\"ok\":false,\"code\":\"busy\",\"nonce\":\"%s\"}}",
                     nonce->valuestring);
            ws_send_text(result);
        }
        return;
    }
    if (!payload || !cJSON_IsObject(payload)) return;
    const cJSON *manifest = cJSON_GetObjectItem(payload, "manifest");
    const cJSON *sig = cJSON_GetObjectItem(payload, "signature");
    const cJSON *nonce = cJSON_GetObjectItem(payload, "nonce");
    const cJSON *target = cJSON_GetObjectItem(payload, "target");
    const cJSON *sha = cJSON_GetObjectItem(payload, "sha256");
    const cJSON *build = cJSON_GetObjectItem(payload, "build");
    const cJSON *size = cJSON_GetObjectItem(payload, "size");
    if (!cJSON_IsString(manifest) || !cJSON_IsString(sig) ||
        !cJSON_IsString(nonce) || !cJSON_IsString(target) || !cJSON_IsString(sha) ||
        !cJSON_IsNumber(build) || !cJSON_IsNumber(size)) {
        ESP_LOGE(TAG, "ota_begin: malformed payload");
        return;
    }
    if (strlen(manifest->valuestring) >= sizeof(s_ota_manifest) ||
        strlen(sig->valuestring) >= sizeof(s_ota_sig) ||

        strlen(nonce->valuestring) >= sizeof(s_ota_nonce) ||
        strlen(target->valuestring) >= sizeof(s_ota_target) ||
        strlen(sha->valuestring) >= sizeof(s_ota_sha)) {
        ESP_LOGE(TAG, "ota_begin: field too large");
        return;
    }
    snprintf(s_ota_manifest, sizeof(s_ota_manifest), "%s", manifest->valuestring);
    snprintf(s_ota_sig, sizeof(s_ota_sig), "%s", sig->valuestring);
    snprintf(s_ota_nonce, sizeof(s_ota_nonce), "%s", nonce->valuestring);
    snprintf(s_ota_target, sizeof(s_ota_target), "%s", target->valuestring);
    snprintf(s_ota_sha, sizeof(s_ota_sha), "%s", sha->valuestring);
    s_ota_build = (uint32_t)build->valuedouble;
    s_ota_size = (uint32_t)size->valuedouble;
    s_ota_begin_pending = true;
    ESP_LOGI(TAG, "ota_begin: build=%u size=%u; closing WS for HTTPS download",
             (unsigned)s_ota_build, (unsigned)s_ota_size);
}

static void ota_handle_commit(cJSON *payload) {
    const cJSON *nonce = payload ? cJSON_GetObjectItem(payload, "nonce") : NULL;
    if (!cJSON_IsString(nonce) || !s_ota_pending_verify) return;
    if (strcmp(nonce->valuestring, s_ota_pending_nonce) != 0) {
        ESP_LOGW(TAG, "ota_commit: nonce mismatch");
        return;
    }
    s_ota_commit_pending = true;
}

static bool ota_verify_offer(void) {
    devicesdk_ota_manifest_t manifest;
    if (!devicesdk_ota_manifest_parse(s_ota_manifest, strlen(s_ota_manifest), &manifest)) {
        ESP_LOGE(TAG, "OTA manifest is not canonical");
        return false;
    }
    if (!devicesdk_ota_offer_fields_match(
            s_ota_target, s_ota_build, s_ota_size, s_ota_sha, manifest.target,
            manifest.build, manifest.size, manifest.sha256)) {
        ESP_LOGE(TAG, "OTA offer fields disagree with the manifest");
        return false;
    }
    if (!devicesdk_ota_target_supported(manifest.target, DEVICESDK_DEVICE_TYPE)) {
        ESP_LOGE(TAG, "OTA manifest targets another board");
        return false;
    }
    const devicesdk_trust_store_t *trust = devicesdk_trust_current();
    int slot = -1;
    for (uint8_t i = 0; i < trust->n_keys; i++) {
        char id[17];
        if (devicesdk_trust_store_key_id(trust, i, id) && strcmp(id, manifest.key_id) == 0) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        ESP_LOGE(TAG, "OTA manifest key_id is not in a trust slot");
        return false;
    }
    uint8_t sig[OTA_MAX_SIG / 2];
    size_t sig_len = 0;
    if (!hex_decode(s_ota_sig, sig, sizeof(sig), &sig_len)) return false;
    if (!devicesdk_ota_manifest_verify(&manifest, trust->keys[slot],
                                       trust->key_len[slot], sig, sig_len)) {
        ESP_LOGE(TAG, "OTA manifest signature invalid");
        return false;
    }
    if (!devicesdk_ota_build_path(project_id, device_id, manifest.build,
                                  s_ota_path, sizeof(s_ota_path))) {
        ESP_LOGE(TAG, "OTA path identifiers are unsafe");
        return false;
    }
    uint32_t running = devicesdk_build_seq_running();
    uint32_t floor = devicesdk_build_seq_floor_load();
    if (devicesdk_build_seq_check(running, manifest.build, floor, manifest.min_build) !=
        DEVICESDK_BUILD_SEQ_ACCEPT) {
        ESP_LOGE(TAG, "OTA anti-downgrade refused build %u (running %u floor %u min %u)",
                 (unsigned)manifest.build, (unsigned)running, (unsigned)floor,
                 (unsigned)manifest.min_build);
        return false;
    }
    return true;
}

static bool ota_download_and_install(void) {
    const esp_partition_t *update = esp_ota_get_next_update_partition(NULL);
    if (!update || !s_ca_pem) {
        ESP_LOGE(TAG, "OTA: no OTA partition or no pinned CA");
        return false;
    }
    // TLS + streaming SHA-256 need headroom; refuse before allocating the
    // HTTPS client instead of failing mid-handshake (guard may restart or
    // degrade according to its NVS counter).
    if (!heap_guard(DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD)) return false;
    char url[320];
    snprintf(url, sizeof(url), "https://%s%s", api_host, s_ota_path);
    esp_http_client_config_t cfg = {
        .url = url,
        .cert_pem = s_ca_pem,
        .cert_len = s_ca_pem_len + 1,
        .timeout_ms = 60000,
        .disable_auto_redirect = true,
    };
    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (!client) return false;
    char auth[256];
    snprintf(auth, sizeof(auth), "Bearer %s", api_token);
    esp_http_client_set_header(client, "Authorization", auth);
    esp_http_client_set_header(client, "X-OTA-Nonce", s_ota_nonce);
    esp_ota_handle_t ota = 0;
    bool ok = false;
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    uint8_t digest[32];
    uint32_t total = 0;
    if (esp_ota_begin(update, s_ota_size, &ota) != ESP_OK) goto done;
    if (mbedtls_sha256_starts(&sha, 0) != 0) goto abort;
    if (esp_http_client_open(client, 0) != ESP_OK) goto abort;
    int content_len = esp_http_client_fetch_headers(client);
    if (esp_http_client_get_status_code(client) != 200 || content_len != (int)s_ota_size) {
        ESP_LOGE(TAG, "OTA HTTP status/length invalid (%d/%d)",
                 esp_http_client_get_status_code(client), content_len);
        goto abort;
    }
    uint8_t buf[1024];
    while (true) {
        int n = esp_http_client_read(client, (char *)buf, sizeof(buf));
        if (n < 0) goto abort;
        if (n == 0) break;
        if (total + (uint32_t)n > s_ota_size) goto abort;
        if (mbedtls_sha256_update(&sha, buf, (size_t)n) != 0) goto abort;
        if (esp_ota_write(ota, buf, (size_t)n) != ESP_OK) goto abort;
        total += (uint32_t)n;
    }
    if (total != s_ota_size) goto abort;
    if (mbedtls_sha256_finish(&sha, digest) != 0) goto abort;
    char hex[65];
    for (unsigned i = 0; i < 32; i++) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    if (strcmp(hex, s_ota_sha) != 0) {
        ESP_LOGE(TAG, "OTA sha256 mismatch");
        goto abort;
    }
    ESP_LOGI(TAG, "OTA download complete (%u bytes); validating image",
             (unsigned)total);
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS) && \
    CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS > 0
    ESP_LOGW(TAG, "FAULT_INJECT: delaying %d ms before esp_ota_end",
             CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS);
    vTaskDelay(pdMS_TO_TICKS(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS));
#endif
    if (esp_ota_end(ota) != ESP_OK) { ota = 0; goto done; }
    ota = 0;
    ESP_LOGI(TAG, "OTA image validated (esp_ota_end ok)");
    esp_app_desc_t desc;
    uint32_t image_build = 0;
    if (esp_ota_get_partition_description(update, &desc) != ESP_OK ||
        !devicesdk_build_version_parse(desc.version, &image_build) ||
        image_build != s_ota_build ||
        devicesdk_build_seq_check(devicesdk_build_seq_running(), image_build,
                                  devicesdk_build_seq_floor_load(), 0) !=
            DEVICESDK_BUILD_SEQ_ACCEPT) {
        ESP_LOGE(TAG, "OTA image description/build validation failed");
        goto done;
    }
    nvs_handle_t h;
    if (nvs_open("devcfg", NVS_READWRITE, &h) != ESP_OK) goto done;
    if (nvs_set_str(h, "ota_nonce", s_ota_nonce) != ESP_OK ||
        nvs_commit(h) != ESP_OK) {
        nvs_close(h);
        ESP_LOGE(TAG, "OTA nonce persist failed; not touching boot partition");
        goto done;
    }
    nvs_close(h);
    if (esp_ota_set_boot_partition(update) != ESP_OK) goto done;
    ESP_LOGI(TAG, "OTA boot partition set; rebooting");
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS) && \
    CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS > 0
    ESP_LOGW(TAG, "FAULT_INJECT: delaying %d ms after set_boot_partition",
             CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS);
    vTaskDelay(pdMS_TO_TICKS(CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS));
#endif
    ok = true;
    goto done;
abort:
    if (ota) esp_ota_abort(ota);
done:
    mbedtls_sha256_free(&sha);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);
    return ok;
}

static void ota_run_pending(void) {
    if (!s_ota_begin_pending) return;
    s_ota_begin_pending = false;
    if (!ota_verify_offer()) {
        ESP_LOGE(TAG, "OTA offer refused");
        snprintf(s_ota_result_code, sizeof(s_ota_result_code), "manifest_invalid");
        snprintf(s_ota_result_nonce, sizeof(s_ota_result_nonce), "%s", s_ota_nonce);
        s_ota_result_pending = true;
        // The WS is still up on an offer-only rejection: close it so the
        // pending ota_result is flushed by the next handshake.
        ws_client_stop();
        ws_restart_at_ms = xTaskGetTickCount() * portTICK_PERIOD_MS + 2000;
        return;
    }
    ws_client_stop();
    vTaskDelay(pdMS_TO_TICKS(100));
    ESP_LOGI("Heap", "OTA download start: free=%u largest=%u stack_hwm=%u",
             (unsigned)esp_get_free_heap_size(),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT),
             (unsigned)uxTaskGetStackHighWaterMark(NULL));
    bool ok = ota_download_and_install();
    if (ok) {
        ESP_LOGI(TAG, "OTA installed; rebooting");
        vTaskDelay(pdMS_TO_TICKS(200));
        esp_restart();
    }
    ESP_LOGE(TAG, "OTA failed; staying on the current image");
    snprintf(s_ota_result_code, sizeof(s_ota_result_code), "download_failed");
    snprintf(s_ota_result_nonce, sizeof(s_ota_result_nonce), "%s", s_ota_nonce);
    s_ota_result_pending = true;
    ws_restart_at_ms = xTaskGetTickCount() * portTICK_PERIOD_MS + 2000;
}

static void websocket_task(void *pvParameters) {
    ESP_LOGI(TAG, "WebSocket task started");

    char ws_path[256];
    snprintf(ws_path, sizeof(ws_path), "/v1/projects/%s/devices/%s/connect/websocket", project_id, device_id);

    char uri[512];
    char auth_header[256];
    // TLS is mandatory. The only plaintext path is a development build with
    // CONFIG_DEVICESDK_ALLOW_PLAINTEXT and an explicit :port host; there is no
    // automatic wss -> ws fallback.
    bool allow_plaintext = false;
#ifdef CONFIG_DEVICESDK_ALLOW_PLAINTEXT
    allow_plaintext = true;
#endif
    const bool use_tls = !(allow_plaintext && strchr(api_host, ':') != NULL);
    s_use_tls = use_tls;
    if (!use_tls) {
        ESP_LOGW(TAG, "PLAINTEXT ws:// enabled by explicit development flag");
    }
    snprintf(uri, sizeof(uri), "%s://%s%s", use_tls ? "wss" : "ws", api_host, ws_path);
    ESP_LOGI(TAG, "connecting to %s", uri);
    snprintf(auth_header, sizeof(auth_header), "Authorization: Bearer %s\r\n", api_token);
    size_t token_len = strlen(api_token);
    ESP_LOGI(TAG, "using api token ...%s",
             token_len >= 4 ? api_token + token_len - 4 : "????");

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
        // The ESP ws client dispatches events inside its internal task;
        // our event handler parses cJSON, logs the message, and queues a
        // worker_command_t. Measured peak ~8.9 KB on C3 for trivial
        // commands — the 4 KB default overflows hard, 8 KB still fell
        // short by ~700 B. Keep headroom for larger frames.
        .task_stack = 16384,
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
        // The device_connected frame (capabilities + trust ids) is built on
        // this task with a 1536-byte buffer; raise the library default (4 KB)
        // so the handshake cannot grow into the stack.
        .task_stack = 6 * 1024,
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
                if (!ws_user_commands_seen) devicesdk_hal_blink_led(3);
            } else if (want_display == WS_DISPLAY_SERVER) {
                display_boot_text("Server");
            }
        }

        if (s_ota_begin_pending) {
            ota_run_pending();
        }
        if (s_ota_pending_verify) {
            if (s_ota_commit_pending) {
                s_ota_commit_pending = false;
                if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
                    if (!devicesdk_build_seq_floor_commit(devicesdk_build_seq_running())) {
                        ESP_LOGE(TAG, "build floor commit failed after mark_valid");
                    }
                    nvs_handle_t h;
                    if (nvs_open("devcfg", NVS_READWRITE, &h) == ESP_OK) {
                        (void)nvs_erase_key(h, "ota_nonce");
                        (void)nvs_commit(h);
                        nvs_close(h);
                    }
                    char result[160];
                    snprintf(result, sizeof(result),
                             "{\"type\":\"ota_result\",\"payload\":{\"ok\":true,\"version\":\"%s\",\"build\":%u,\"nonce\":\"%s\"}}",
                             DEVICESDK_FIRMWARE_VERSION,
                             (unsigned)devicesdk_build_seq_running(),
                             s_ota_pending_nonce);
                    ws_send_text(result);
                    s_ota_pending_verify = false;
                    ESP_LOGI(TAG, "OTA commit accepted; build floor=%u",
                             (unsigned)devicesdk_build_seq_floor_load());
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID)
                    ESP_LOGE(TAG, "FAULT_INJECT: panic after mark_valid (build %u)",
                             (unsigned)devicesdk_build_seq_running());
                    vTaskDelay(pdMS_TO_TICKS(1000));
                    abort();
#endif
                }
            }
            if (s_ota_pending_since != 0 &&
                (int32_t)(now - s_ota_pending_since) > 10 * 60 * 1000) {
                ESP_LOGE(TAG, "OTA commit timeout; rolling back");
                esp_ota_mark_app_invalid_rollback_and_reboot();
            }
        }
        if (ws_connected) {
            // Process responses from worker task and send via WebSocket
            process_worker_responses();
            process_gpio_notifications();

            // Ping keepalive
            if (now - last_ping_time > DEVICESDK_PING_INTERVAL_MS) {
                ws_send_text("{\"type\":\"ping\"}");
                last_ping_time = now;
            }
        } else {
            // Nobody is draining the queues while offline: drop stale work so
            // the worker can never block on a full response queue.
            worker_response_t stale;
            while (xQueueReceive(response_queue, &stale, 0) == pdTRUE) { }
            gpio_notification_t stale_gpio;
            while (xQueueReceive(gpio_notification_queue, &stale_gpio, 0) == pdTRUE) { }
        }

        // Stops are requested by the event handler (which must never call
        // stop() itself) and executed here. Every branch ends with ws_connected
        // false and a timer that restarts the client.
        if (ws_rate_limit_stop_requested) {
            ws_rate_limit_stop_requested = false;
            ws_client_stop();
            if (rate_limit_reconnect_at_ms == 0) {
                ws_restart_at_ms = now + 5000;
            }
        } else if (ws_auth_stop_requested) {
            ws_auth_stop_requested = false;
            ws_client_stop();
            ws_auth_retry_at_ms = now + WS_AUTH_RETRY_MS;
            ws_restart_at_ms = 0;
            ESP_LOGW(TAG, "WebSocket suspended; next token probe in %u min",
                     (unsigned)(WS_AUTH_RETRY_MS / 60000));
        } else if (ws_reconnect_stop_requested) {
            ws_reconnect_stop_requested = false;
            ws_client_stop();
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

static bool nvs_read_str(nvs_handle_t h, const char *key, char *out, size_t cap) {
    size_t len = 0;
    if (nvs_get_str(h, key, NULL, &len) != ESP_OK || len == 0 || len > cap) return false;
    return nvs_get_str(h, key, out, &len) == ESP_OK;
}

// Config lives in NVS after the first patched USB boot. OTA images are
// unpatched, so they must recover Wi-Fi/token/host/IDs from NVS (plans/017 D1).
static int cfg_nvs_set_str(void *ctx, const char *key, const char *value) {
    return nvs_set_str(*(nvs_handle_t *)ctx, key, value) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_set_blob(void *ctx, const char *key, const void *data, size_t len) {
    return nvs_set_blob(*(nvs_handle_t *)ctx, key, data, len) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_erase(void *ctx, const char *key) {
    return nvs_erase_key(*(nvs_handle_t *)ctx, key) == ESP_OK ? 0 : 1;
}

static int cfg_nvs_commit(void *ctx) {
    return nvs_commit(*(nvs_handle_t *)ctx) == ESP_OK ? 0 : 1;
}

static const devicesdk_config_store_ops_t CFG_NVS_OPS = {
    cfg_nvs_set_str, cfg_nvs_set_blob, cfg_nvs_erase, cfg_nvs_commit};

static void config_load_or_seed(void) {
    // Snapshot the compiled (possibly patched) values before touching NVS.
    char compiled_ssid[sizeof(wifi_ssid)];
    char compiled_pass[sizeof(wifi_password)];
    char compiled_token[sizeof(api_token)];
    char compiled_host[sizeof(api_host)];
    char compiled_project[sizeof(project_id)];
    char compiled_device[sizeof(device_id)];
    snprintf(compiled_ssid, sizeof(compiled_ssid), "%s", wifi_ssid);
    snprintf(compiled_pass, sizeof(compiled_pass), "%s", wifi_password);
    snprintf(compiled_token, sizeof(compiled_token), "%s", api_token);
    snprintf(compiled_host, sizeof(compiled_host), "%s", api_host);
    snprintf(compiled_project, sizeof(compiled_project), "%s", project_id);
    snprintf(compiled_device, sizeof(compiled_device), "%s", device_id);

    volatile const char *marker = CFG_MARKER;
    const bool looks_unpatched = *marker != '\0';

    uint8_t compiled_hash[32];
    char hash_input[512];
    snprintf(hash_input, sizeof(hash_input), "%s|%s|%s|%s|%s|%s",
             compiled_ssid, compiled_pass, compiled_token, compiled_host,
             compiled_project, compiled_device);
    devicesdk_sha256(hash_input, strlen(hash_input), compiled_hash);

    char nvs_ssid[sizeof(wifi_ssid)];
    char nvs_pass[sizeof(wifi_password)];
    char nvs_token[sizeof(api_token)];
    char nvs_host[sizeof(api_host)];
    char nvs_project[sizeof(project_id)];
    char nvs_device[sizeof(device_id)];
    bool nvs_complete = false;
    bool has_hash = false;
    bool hash_matches = false;

    nvs_handle_t h = 0;
    const bool opened = nvs_open("devcfg", NVS_READWRITE, &h) == ESP_OK;
    if (!opened) {
        ESP_LOGW(TAG, "config: nvs_open failed; using compiled values");
        return;
    }
    {
        nvs_complete = nvs_read_str(h, "wifi_ssid", nvs_ssid, sizeof(nvs_ssid)) &&
                       nvs_read_str(h, "wifi_pass", nvs_pass, sizeof(nvs_pass)) &&
                       nvs_read_str(h, "api_token", nvs_token, sizeof(nvs_token)) &&
                       nvs_read_str(h, "api_host", nvs_host, sizeof(nvs_host)) &&
                       nvs_read_str(h, "project_id", nvs_project, sizeof(nvs_project)) &&
                       nvs_read_str(h, "device_id", nvs_device, sizeof(nvs_device));
        uint8_t stored_hash[32];
        size_t stored_len = sizeof(stored_hash);
        has_hash = nvs_get_blob(h, "cfg_hash_usb", stored_hash, &stored_len) == ESP_OK &&
                   stored_len == sizeof(stored_hash);
        hash_matches = has_hash &&
                       memcmp(stored_hash, compiled_hash, sizeof(compiled_hash)) == 0;
    }

    const config_seed_action_t action = devicesdk_config_seed_decide(
        nvs_complete, looks_unpatched, has_hash, hash_matches);
    s_config_valid = true;
    if (action == CONFIG_USE_NVS) {
        snprintf(wifi_ssid, sizeof(wifi_ssid), "%s", nvs_ssid);
        snprintf(wifi_password, sizeof(wifi_password), "%s", nvs_pass);
        snprintf(api_token, sizeof(api_token), "%s", nvs_token);
        snprintf(api_host, sizeof(api_host), "%s", nvs_host);
        snprintf(project_id, sizeof(project_id), "%s", nvs_project);
        snprintf(device_id, sizeof(device_id), "%s", nvs_device);
        ESP_LOGI(TAG, "config loaded from NVS");
    } else if (action == CONFIG_USE_COMPILED_UNPATCHED) {
        ESP_LOGE(TAG, "config missing: unpatched image; refusing to seed placeholders");
        s_config_valid = false;
    } else {
        if (action == CONFIG_REFRESH_FROM_COMPILED) {
            ESP_LOGI(TAG, "config refreshed from a new patched USB image");
        } else {
            ESP_LOGI(TAG, "config seeded from the compiled USB image");
        }
        const char *const fields[][2] = {
            {"wifi_ssid", compiled_ssid},
            {"wifi_pass", compiled_pass},
            {"api_token", compiled_token},
            {"api_host", compiled_host},
            {"project_id", compiled_project},
            {"device_id", compiled_device},
        };
        if (!devicesdk_config_store(&CFG_NVS_OPS, &h, fields, 6, compiled_hash)) {
            ESP_LOGE(TAG, "config: NVS seed/refresh failed; rolled back, retrying next boot");
        }
    }
    nvs_close(h);
}
void app_main(void) {
    ESP_LOGI(TAG, "Starting DeviceSDK Client");

    // Sanitize binary-patched credentials (strip null padding)
    sanitize_credential(RAW_SSID, sizeof(RAW_SSID), wifi_ssid, sizeof(wifi_ssid));
    sanitize_credential(RAW_PASSWORD, sizeof(RAW_PASSWORD), wifi_password, sizeof(wifi_password));
    sanitize_credential(RAW_TOKEN, sizeof(RAW_TOKEN), api_token, sizeof(api_token));
    sanitize_credential(RAW_HOST, sizeof(RAW_HOST), api_host, sizeof(api_host));
    sanitize_credential(RAW_PROJECT_ID, sizeof(RAW_PROJECT_ID), project_id, sizeof(project_id));
    sanitize_credential(RAW_DEVICE_ID, sizeof(RAW_DEVICE_ID), device_id, sizeof(device_id));

    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);
    config_load_or_seed();
    ESP_LOGI("Heap", "app_main stack hwm=%u bytes",
             (unsigned)(uxTaskGetStackHighWaterMark(NULL) * sizeof(StackType_t)));

    // Declarative trust store (plans/017 D3c): load the A/B NVS blobs and seed
    // from the patched TRUST_BLOCK when needed. A missing/unpatched block is
    // logged and leaves an empty store; it never panics or reboot-loops.
    devicesdk_trust_boot_init();
    {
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
    ota_load_pending();
    ota_log_boot_state();
    ESP_LOGI(TAG, "Build sequence: %u (floor %u)",
             (unsigned)devicesdk_build_seq_running(),
             (unsigned)devicesdk_build_seq_floor_load());
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING)
    if (s_ota_pending_verify) {
        ESP_LOGE(TAG, "FAULT_INJECT: panic before mark_valid (build %u)",
                 (unsigned)devicesdk_build_seq_running());
        abort();
    }
#endif
#if defined(CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING)
    if (s_ota_pending_verify) {
        ESP_LOGE(TAG, "FAULT_INJECT: blocking app_main for task WDT (build %u)",
                 (unsigned)devicesdk_build_seq_running());
        volatile uint32_t fault_spin = 0;
        while (1) {
            fault_spin++;
        }
    }
#endif

    // The mapping in boot_reason.c duplicates the esp_reset_reason_t values so
    // it can be host-tested; prove the numbers still match this IDF version.
    _Static_assert(ESP_RST_EXT == DEVICESDK_RST_EXT, "reset enum drift");
    _Static_assert(ESP_RST_POWERON == DEVICESDK_RST_POWERON, "reset enum drift");
    _Static_assert(ESP_RST_SW == DEVICESDK_RST_SW, "reset enum drift");
    _Static_assert(ESP_RST_PANIC == DEVICESDK_RST_PANIC, "reset enum drift");
    _Static_assert(ESP_RST_INT_WDT == DEVICESDK_RST_INT_WDT, "reset enum drift");
    _Static_assert(ESP_RST_TASK_WDT == DEVICESDK_RST_TASK_WDT, "reset enum drift");
    _Static_assert(ESP_RST_WDT == DEVICESDK_RST_WDT, "reset enum drift");
    _Static_assert(ESP_RST_DEEPSLEEP == DEVICESDK_RST_DEEPSLEEP, "reset enum drift");
    _Static_assert(ESP_RST_BROWNOUT == DEVICESDK_RST_BROWNOUT, "reset enum drift");
    _Static_assert(ESP_RST_SDIO == DEVICESDK_RST_SDIO, "reset enum drift");
    esp_reset_reason_t boot_reason = esp_reset_reason();
    bool command_reboot = devicesdk_hal_consume_command_reboot();
    snprintf(s_reset_reason, sizeof(s_reset_reason), "%s",
             devicesdk_reset_reason_name((int)boot_reason, command_reboot));
    ESP_LOGI(TAG, "reset reason: %s (code %d)", s_reset_reason, (int)boot_reason);

    devicesdk_hal_init();
    // Probe + init the on-board OLED (FN4 / 0.42" boards). NACK on boards
    // without one (DevKitM-1) → boot text becomes a no-op for the rest of boot.
    display_boot_init();
    display_boot_text("Booting");
    devicesdk_hal_blink_led(1);

    // Initialize inter-task queues
    cmd_queue = xQueueCreate(8, sizeof(worker_command_t));
    // 24 slots: a short burst of acks must not be dropped while the server is
    // reading slower than the script sends. Drops are counted and surfaced in
    // the heartbeat (worker_response_queue_drops).
    response_queue = xQueueCreate(24, sizeof(worker_response_t));
    gpio_notification_queue = xQueueCreate(32, sizeof(gpio_notification_t));

    // Initialize shared buffers and the WebSocket reassembly state machine
    shared_buffers_init();
    ws_rx_state_init(&s_ws_rx, s_ws_rx_frame, WS_RX_FRAME_MAX);

    // Initialize worker task state
    worker_task_init();

    // Initialize WebSocket handler with command queue
    websocket_handler_init(cmd_queue);

    wifi_init_sta();
    wifi_wait_or_setup();

    // Start worker task - 16 KB needed: handle_display_update puts a
    // 1 KB MAX_DISPLAY_BUFFER_SIZE fb_data[] + 192 B segments[] on stack
    // before recursing into the SSD1306/SH1106 driver + I2C writes.
    // Pinned to DEVICESDK_WORKER_CORE (see the static assert near the top).
    xTaskCreatePinnedToCore(worker_task_entry, "worker", 16384, NULL, 4,
                            &s_worker_task_handle, DEVICESDK_WORKER_CORE);

    // Start WebSocket task (higher priority)
    xTaskCreate(websocket_task, "websocket", 8192, NULL, 5, &s_ws_task_handle);

#if CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S > 0
    esp_timer_handle_t heartbeat_timer = NULL;
    esp_timer_create_args_t heartbeat_args = {
        .callback = heartbeat_cb,
        .name = "heartbeat",
    };
    if (esp_timer_create(&heartbeat_args, &heartbeat_timer) == ESP_OK) {
        esp_timer_start_periodic(heartbeat_timer,
                                 (uint64_t)CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S * 1000000ULL);
        ESP_LOGI(TAG, "Diagnostic heartbeat every %d s", CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S);
    }
#endif
}
