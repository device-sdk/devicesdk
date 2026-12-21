#ifndef DEVICESDK_HEAP_GUARD_POLICY_H
#define DEVICESDK_HEAP_GUARD_POLICY_H

#include <stdint.h>

/**
 * Pure heap-guard policy shared by the ESP32 firmware and host tests.
 *
 * A TLS connect normally needs HEAP_MIN_FREE free and HEAP_MIN_LARGEST
 * contiguous bytes. After an OTA download the WebSocket/TLS tear-down can
 * leave enough free heap but a smaller contiguous block; TLS connect is then
 * retried with the OTA-sized threshold a bounded number of consecutive times
 * before falling back to the restart/defragmentation path (bounded by
 * HEAP_LOW_MAX_RESTARTS through the persisted heap_low counter).
 */

typedef enum {
    DEVICESDK_HEAP_STAGE_TLS_CONNECT = 0,
    DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD = 1,
} devicesdk_heap_stage_t;

typedef enum {
    DEVICESDK_HEAP_OK = 0,
    DEVICESDK_HEAP_ALLOW_REDUCED = 1,
    DEVICESDK_HEAP_RESTART = 2,
    DEVICESDK_HEAP_DEGRADED = 3,
} devicesdk_heap_decision_t;

typedef struct {
    devicesdk_heap_stage_t stage;
    uint32_t free_heap;
    uint32_t largest;
    uint32_t min_free;
    uint32_t min_largest;
    uint32_t ota_min_largest;
    uint32_t tls_free_margin;
    uint32_t max_reduced_failures;
    uint32_t reduced_failures;
    uint32_t heap_low_count;
    uint32_t max_low_restarts;
} devicesdk_heap_guard_input_t;

devicesdk_heap_decision_t devicesdk_heap_guard_decide(
    const devicesdk_heap_guard_input_t *in);

#endif // DEVICESDK_HEAP_GUARD_POLICY_H
