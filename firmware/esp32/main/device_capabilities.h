#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/**
 * Firmware capability table (F1.3).
 *
 * This is the single source of truth for what this firmware implements:
 *   - `websocket_handler.c` refuses any command type not listed here, and
 *   - the `device_connected` handshake advertises exactly these names.
 * Adding a command therefore means adding it to the table and to the
 * dispatcher; a command the table forgets is unreachable by design (the
 * host test `test_device_capabilities` cross-checks the two).
 */

/** Wire protocol version announced in the handshake (must match the server). */
#define DEVICESDK_PROTOCOL_VERSION 1

/** Largest WS frame this firmware reassembles; larger frames are rejected. */
#define DEVICESDK_MAX_FRAME_BYTES 4608

/** Largest command payload accepted by the server and firmware (bytes). */
#define DEVICESDK_MAX_COMMAND_PAYLOAD_BYTES 4096

/**
 * Buffer for the serialized `device_connected` handshake. 768 bytes was tight
 * once the addressable-LED capabilities were added, and the trust-store ids
 * (up to 5 x 16 hex chars) plus build_seq raised it again; 1536 leaves room
 * without silently dropping the handshake.
 */
#define DEVICESDK_CONNECTED_MESSAGE_MAX_LEN 1536

extern const char *const DEVICESDK_COMMAND_CAPABILITIES[];
extern const size_t DEVICESDK_COMMAND_CAPABILITY_COUNT;

/**
 * Optional boot diagnostics sent in the `device_connected` handshake
 * (`payload.telemetry`). Additive: the server schema is passthrough and drops
 * a malformed object without rejecting the handshake. `reset_reason` uses the
 * vocabulary shared with the Pico firmware (see boot_reason.h).
 */
typedef struct {
    uint32_t uptime_ms;
    uint32_t free_heap_bytes;
    uint32_t largest_free_block_bytes;
    // RSSI is only meaningful while associated; false omits the field instead
    // of reporting a fake 0 dBm.
    bool has_rssi;
    int16_t rssi_dbm;
    const char *reset_reason;
    // The fail-safe outputs were set while the device was offline.
    bool failsafe_applied;
    uint32_t local_rules;
    uint32_t offline_readings;
} devicesdk_telemetry_t;

/** Whether this firmware implements a command type. */
bool devicesdk_command_is_supported(const char *type);

/**
 * Builds the full `device_connected` frame (envelope included) into `buf`,
 * advertising the protocol version, firmware/device identity, capability list
 * and limits. Returns false when the buffer is too small.
 */
bool devicesdk_build_connected_message(
    const char *firmware_version,
    const char *device_type,
    const devicesdk_telemetry_t *telemetry,
    char *buf,
    size_t buf_len);
