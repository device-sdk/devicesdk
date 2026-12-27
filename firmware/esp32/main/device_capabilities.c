#include "device_capabilities.h"

#include <string.h>

#include "build_seq.h"
#include "cJSON.h"
#include "trust_store.h"

#if defined(ESP_PLATFORM)
// Real firmware: derive OTA support from the partition table and report the
// physical flash size. The host unit tests compile this file without IDF, so
// the fields stay absent there (both are optional in the server schema).
#include "esp_flash.h"
#include "esp_ota_ops.h"
#endif

/**
 * Keep this list in sync with `handle_websocket_message()`: it is the
 * authoritative "what this firmware can do" set. Order is irrelevant.
 * `set_pin_config` is intentionally absent - no firmware implements it yet.
 */
const char *const DEVICESDK_COMMAND_CAPABILITIES[] = {
    "reboot",
    "deep_sleep",
    "set_gpio_state",
    "get_pin_state",
    "set_pwm_state",
    "configure_gpio_input_monitoring",
    "configure_button",
    "i2c_configure",
    "i2c_scan",
    "i2c_write",
    "i2c_read",
    "i2c_batch_write",
    "display_update",
    "get_temperature",
    "onewire_search",
    "onewire_read_temp",
    "dht_read",
    "counter_configure",
    "counter_read",
    "watchdog_configure",
    "watchdog_feed",
    "configure_failsafe",
    "configure_local_rules",
    "configure_offline_readings",
    "spi_configure",
    "spi_transfer",
    "spi_write",
    "spi_read",
    "uart_configure",
    "uart_write",
    "uart_read",
    "uart_listen",
#ifdef CONFIG_DEVICESDK_LED_IS_ADDRESSABLE
    // Addressable LED support (WS2812). The command names are shared with the
    // Pico firmware; on ESP32 they are backed by the led_strip component.
    "pio_ws2812_configure",
    "pio_ws2812_update",
#endif
};

const size_t DEVICESDK_COMMAND_CAPABILITY_COUNT =
    sizeof(DEVICESDK_COMMAND_CAPABILITIES) / sizeof(DEVICESDK_COMMAND_CAPABILITIES[0]);

bool devicesdk_command_is_supported(const char *type) {
    if (!type) return false;
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        if (strcmp(type, DEVICESDK_COMMAND_CAPABILITIES[i]) == 0) return true;
    }
    return false;
}

bool devicesdk_build_connected_message(
    const char *firmware_version,
    const char *device_type,
    const devicesdk_telemetry_t *telemetry,
    char *buf,
    size_t buf_len) {
    if (!firmware_version || !device_type || !buf || buf_len == 0) return false;

    cJSON *root = cJSON_CreateObject();
    if (!root) return false;
    cJSON *payload = cJSON_CreateObject();
    if (!payload) {
        cJSON_Delete(root);
        return false;
    }

    cJSON_AddStringToObject(root, "type", "device_connected");
    cJSON_AddNumberToObject(payload, "protocol", DEVICESDK_PROTOCOL_VERSION);
    cJSON_AddStringToObject(payload, "firmware_version", firmware_version);
    cJSON_AddStringToObject(payload, "device_type", device_type);

    // OTA is derived from the partition table, not from a build flag: a board
    // with a layout from before 1.1.0 has no next update partition.
    bool has_ota = false;
    uint32_t flash_size = 0;
#if defined(ESP_PLATFORM)
    has_ota = esp_ota_get_next_update_partition(NULL) != NULL;
    if (esp_flash_get_size(NULL, &flash_size) != ESP_OK) {
        flash_size = 0;
    }
#endif
    if (flash_size > 0) {
        cJSON_AddNumberToObject(payload, "flash_size", (double)flash_size);
    }

    // build_seq comes from the running image description (D3), never from the
    // version of a manifest received over the wire. Host builds parse the
    // compile-time version string so the handshake is testable without IDF.
    uint32_t build_seq = 0;
#if defined(ESP_PLATFORM)
    build_seq = devicesdk_build_seq_running();
#else
    (void)devicesdk_build_version_parse(firmware_version, &build_seq);
#endif
    if (build_seq > 0) {
        cJSON_AddNumberToObject(payload, "build_seq", (double)build_seq);
    }

    // Trust state is advisory: the server parses these in isolation and never
    // rejects the handshake for a malformed value. IDs are the first 8 bytes
    // of SHA-256(SPKI/DER) as hex, not slot indices.
    const devicesdk_trust_store_t *trust = devicesdk_trust_current();
    cJSON_AddNumberToObject(payload, "trust_seq", (double)trust->trust_seq);
    if (trust->n_keys > 0) {
        cJSON *key_ids = cJSON_AddArrayToObject(payload, "ota_key_ids");
        for (uint8_t i = 0; key_ids && i < trust->n_keys; i++) {
            char id[17];
            if (devicesdk_trust_store_key_id(trust, i, id)) {
                cJSON_AddItemToArray(key_ids, cJSON_CreateString(id));
            }
        }
    }
    if (trust->n_cas > 0) {
        cJSON *ca_ids = cJSON_AddArrayToObject(payload, "ca_ids");
        for (uint8_t i = 0; ca_ids && i < trust->n_cas; i++) {
            char id[17];
            if (devicesdk_trust_store_ca_id(trust, i, id)) {
                cJSON_AddItemToArray(ca_ids, cJSON_CreateString(id));
            }
        }
    }

    cJSON *capabilities = cJSON_AddArrayToObject(payload, "capabilities");
    cJSON *limits = cJSON_AddObjectToObject(payload, "limits");
    if (!capabilities || !limits) {
        cJSON_Delete(root);
        return false;
    }
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        cJSON_AddItemToArray(
            capabilities, cJSON_CreateString(DEVICESDK_COMMAND_CAPABILITIES[i]));
    }
    if (has_ota) {
        cJSON_AddItemToArray(capabilities, cJSON_CreateString("ota"));
    }
    cJSON_AddNumberToObject(limits, "max_frame_bytes", DEVICESDK_MAX_FRAME_BYTES);
    cJSON_AddNumberToObject(
        limits, "max_command_payload_bytes", DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES);

    if (telemetry) {
        cJSON *t = cJSON_AddObjectToObject(payload, "telemetry");
        if (!t) {
            cJSON_Delete(root);
            return false;
        }
        cJSON_AddNumberToObject(t, "uptime_ms", (double)telemetry->uptime_ms);
        cJSON_AddNumberToObject(t, "free_heap_bytes", (double)telemetry->free_heap_bytes);
        cJSON_AddNumberToObject(t, "largest_free_block_bytes",
                                (double)telemetry->largest_free_block_bytes);
        if (telemetry->has_rssi) {
            cJSON_AddNumberToObject(t, "rssi_dbm", (double)telemetry->rssi_dbm);
        }
        cJSON_AddStringToObject(t, "reset_reason",
                                telemetry->reset_reason ? telemetry->reset_reason
                                                        : "unknown");
        if (telemetry->failsafe_applied) {
            cJSON_AddBoolToObject(t, "failsafe_applied", true);
        }
        if (telemetry->local_rules) {
            cJSON_AddNumberToObject(t, "local_rules", telemetry->local_rules);
        }
        if (telemetry->offline_readings) {
            cJSON_AddNumberToObject(t, "offline_readings", telemetry->offline_readings);
        }
    }

    cJSON_AddItemToObject(root, "payload", payload);

    char *json = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!json) return false;

    size_t len = strlen(json);
    bool fits = len < buf_len;
    if (fits) {
        memcpy(buf, json, len + 1);
    }
    cJSON_free(json);
    return fits;
}
