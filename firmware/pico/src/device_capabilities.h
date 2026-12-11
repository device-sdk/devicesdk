#pragma once

#include <cstddef>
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
 * WS_CLIENT_MAX_RX_FRAME_BYTES (ws_client.h); device_capabilities.cpp asserts
 * it. The follow-up reassembly work in #259 will change this value together
 * with the client buffer.
 */
static constexpr int DEVICESDK_MAX_FRAME_BYTES = 16384;

/** Largest command payload accepted by the server and firmware (bytes). */
static constexpr int DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES = 4096;

extern const char *const DEVICESDK_COMMAND_CAPABILITIES[];
extern const size_t DEVICESDK_COMMAND_CAPABILITY_COUNT;

/** Whether this firmware implements a command type. */
bool devicesdk_command_is_supported(const char *type);

/**
 * Builds the full `device_connected` frame (envelope included) advertising the
 * protocol version, firmware/device identity, capability list and limits.
 */
std::string devicesdk_build_connected_message(const char *firmware_version,
                                              const char *device_type);
