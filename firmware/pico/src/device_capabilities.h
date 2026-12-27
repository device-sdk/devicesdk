#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

/**
 * Firmware capability table (F1.3), Pico side.
 *
 * Single source of truth for what this firmware implements:
 *   - `websocket_handler.cpp` refuses any command type not listed here, and
 *   - the `device_connected` handshake advertises exactly these names.
 */

/** Wire protocol version announced in the handshake (must match the server). */
static constexpr int DEVICESDK_PROTOCOL_VERSION = 1;

/**
 * Largest incoming WS message this firmware accepts (reassembled fragments).
 * This is the number announced as `limits.max_frame_bytes`; the frame
 * parser/reassembler (lib/lwip_ws/ws_frame.h, WS_MAX_MESSAGE_BYTES) and the
 * command dispatcher (websocket_handler.h, MAX_WS_MESSAGE_SIZE) must use the
 * same value, enforced by static_asserts.
 *
 * 4608 = the server's 4096-byte command payload plus the type/id envelope and
 * JSON punctuation, matching the core buildDeviceConnectedFrame default.
 */
static constexpr int DEVICESDK_MAX_FRAME_BYTES = 4608;

/** Largest command payload accepted by the server and firmware (bytes). */
static constexpr int DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES = 4096;

extern const char *const DEVICESDK_COMMAND_CAPABILITIES[];
extern const size_t DEVICESDK_COMMAND_CAPABILITY_COUNT;

/**
 * Optional boot telemetry included in the `device_connected` handshake. The
 * server schema ignores unknown fields (passthrough), so this is additive:
 * older servers keep working and newer ones can surface it in diagnostics.
 */
struct devicesdk_telemetry_t {
    bool present;
    uint32_t uptime_ms;
    uint32_t free_heap_bytes;
    int16_t rssi_dbm;
    const char *reset_reason;  // "power_on", "watchdog", ...
    uint32_t local_rules = 0;
    uint32_t offline_readings = 0;
    bool failsafe_applied = false;  // The fail-safe outputs were set while offline
};

/** What the server needs to know to offer an update over the network. */
struct devicesdk_update_info_t {
    uint32_t flash_size = 0;
    std::vector<std::string> key_ids;  // of the signatures that the board accepts
};

/** Whether this firmware implements a command type. */
bool devicesdk_command_is_supported(const char *type);

/**
 * Builds the full `device_connected` frame (envelope included) advertising the
 * protocol version, firmware/device identity, capability list and limits.
 * `telemetry` and `update` are optional; pass nullptr to omit them.
 */
std::string devicesdk_build_connected_message(const char *firmware_version,
                                              const char *device_type,
                                              const devicesdk_telemetry_t *telemetry = nullptr,
                                              const devicesdk_update_info_t *update = nullptr);
