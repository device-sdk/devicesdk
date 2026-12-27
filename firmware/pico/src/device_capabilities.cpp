#include "device_capabilities.h"

#include <cstring>

#include "picojson.h"
#include "ws_frame.h"

static_assert(DEVICESDK_MAX_FRAME_BYTES == (int)WS_MAX_MESSAGE_BYTES,
              "announced max_frame_bytes must match the WS frame limit");
// The command dispatcher cap (MAX_WS_MESSAGE_SIZE) is wired to
// DEVICESDK_MAX_FRAME_BYTES, so the handshake, reassembly and dispatcher
// cannot drift apart.

/**
 * Keep this list in sync with `handle_websocket_message()`: it is the
 * authoritative "what this firmware can do" set. `set_pin_config` is
 * intentionally absent - no firmware implements it yet.
 */
const char *const DEVICESDK_COMMAND_CAPABILITIES[] = {
    "reboot",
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
    "pio_ws2812_configure",
    "pio_ws2812_update",
};

const size_t DEVICESDK_COMMAND_CAPABILITY_COUNT =
    sizeof(DEVICESDK_COMMAND_CAPABILITIES) /
    sizeof(DEVICESDK_COMMAND_CAPABILITIES[0]);

bool devicesdk_command_is_supported(const char *type) {
    if (type == nullptr) return false;
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        if (std::strcmp(type, DEVICESDK_COMMAND_CAPABILITIES[i]) == 0) return true;
    }
    return false;
}

std::string devicesdk_build_connected_message(const char *firmware_version,
                                              const char *device_type,
                                              const devicesdk_telemetry_t *telemetry,
                                              const devicesdk_update_info_t *update) {
    picojson::object payload;
    payload["protocol"] = picojson::value(static_cast<double>(DEVICESDK_PROTOCOL_VERSION));
    payload["firmware_version"] = picojson::value(firmware_version);
    payload["device_type"] = picojson::value(device_type);

    picojson::array capabilities;
    for (size_t i = 0; i < DEVICESDK_COMMAND_CAPABILITY_COUNT; i++) {
        capabilities.push_back(picojson::value(DEVICESDK_COMMAND_CAPABILITIES[i]));
    }
    if (update) {
        capabilities.push_back(picojson::value("ota"));
        payload["flash_size"] = picojson::value(static_cast<double>(update->flash_size));
        picojson::array key_ids;
        for (const std::string &id : update->key_ids) key_ids.push_back(picojson::value(id));
        payload["ota_key_ids"] = picojson::value(key_ids);
    }
    payload["capabilities"] = picojson::value(capabilities);

    picojson::object limits;
    limits["max_frame_bytes"] =
        picojson::value(static_cast<double>(DEVICESDK_MAX_FRAME_BYTES));
    limits["max_command_payload_bytes"] =
        picojson::value(static_cast<double>(DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES));
    payload["limits"] = picojson::value(limits);

    if (telemetry && telemetry->present) {
        picojson::object t;
        t["uptime_ms"] = picojson::value(static_cast<double>(telemetry->uptime_ms));
        t["free_heap_bytes"] = picojson::value(static_cast<double>(telemetry->free_heap_bytes));
        t["rssi_dbm"] = picojson::value(static_cast<double>(telemetry->rssi_dbm));
        t["reset_reason"] = picojson::value(telemetry->reset_reason ? telemetry->reset_reason : "unknown");
        if (telemetry->local_rules) t["local_rules"] = picojson::value((double)telemetry->local_rules);
        if (telemetry->offline_readings) {
            t["offline_readings"] = picojson::value((double)telemetry->offline_readings);
        }
        if (telemetry->failsafe_applied) t["failsafe_applied"] = picojson::value(true);
        payload["telemetry"] = picojson::value(t);
    }

    picojson::object root;
    root["type"] = picojson::value("device_connected");
    root["payload"] = picojson::value(payload);
    return picojson::value(root).serialize();
}
