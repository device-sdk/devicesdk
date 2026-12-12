#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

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
 * Largest incoming WS frame this firmware buffers. Must stay equal to
 * WS_MAX_MESSAGE_BYTES (lib/lwip_ws/ws_frame.h); device_capabilities.cpp
 * asserts it. The announced value is the reassembled message bound: frames
 * larger than this are rejected as a protocol error.
 */
static constexpr int DEVICESDK_MAX_FRAME_BYTES = 16384;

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
};

/** Whether this firmware implements a command type. */
bool devicesdk_command_is_supported(const char *type);

/**
 * Builds the full `device_connected` frame (envelope included) advertising the
 * protocol version, firmware/device identity, capability list and limits.
 * `telemetry` is optional; pass nullptr to omit it.
 */
std::string devicesdk_build_connected_message(const char *firmware_version,
                                              const char *device_type,
                                              const devicesdk_telemetry_t *telemetry = nullptr);
