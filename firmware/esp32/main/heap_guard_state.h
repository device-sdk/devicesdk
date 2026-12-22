#ifndef DEVICESDK_HEAP_GUARD_STATE_H
#define DEVICESDK_HEAP_GUARD_STATE_H

#include <stdbool.h>
#include <stdint.h>

/**
 * NVS-backed heap_guard counters (heap_low, heap_frag). The storage callbacks
 * are injected so the glue can be tested on the host with a fake NVS.
 */
typedef struct {
    void *ctx;
    uint8_t (*get)(void *ctx, const char *key);
    void (*set)(void *ctx, const char *key, uint8_t value);
} devicesdk_heap_counters_t;

uint8_t devicesdk_heap_counter_get(const devicesdk_heap_counters_t *counters,
                                   const char *key);

/** Saturating increment (0..UINT8_MAX) of a persisted counter. */
uint8_t devicesdk_heap_counter_inc(const devicesdk_heap_counters_t *counters,
                                   const char *key);

/** Resets both heap_low and heap_frag to 0 after a successful connection. */
void devicesdk_heap_counters_reset(const devicesdk_heap_counters_t *counters);

/**
 * Records one failed TLS attempt admitted under the reduced threshold.
 * Returns false without touching NVS when reduced_attempt is false; on true
 * clears the flag, increments heap_frag and returns the new value via out_count.
 */
bool devicesdk_heap_record_reduced_failure(
    const devicesdk_heap_counters_t *counters,
    volatile bool *reduced_attempt,
    uint8_t *out_count);

/**
 * Tracks the first WEBSOCKET_EVENT_BEFORE_CONNECT after ws_client_start().
 * ws_client_start() already evaluates heap_guard() before creating the client
 * task, so the first BEFORE_CONNECT must not log/re-evaluate it; every later
 * automatic reconnect attempt must re-enter heap_guard(). The flag is set by
 * ws_client_start() (websocket_task) and consumed by the WS event task; it is
 * volatile because it is a single-byte cross-task handoff like ws_stop_by_us.
 */
void devicesdk_ws_retry_guard_mark_start(volatile bool *guard_done_on_start);
bool devicesdk_ws_retry_guard_should_guard(volatile bool *guard_done_on_start);
void devicesdk_ws_retry_guard_cancel_start(volatile bool *guard_done_on_start);

#endif // DEVICESDK_HEAP_GUARD_STATE_H
