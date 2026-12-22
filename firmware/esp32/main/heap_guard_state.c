#include "heap_guard_state.h"

#include <limits.h>

uint8_t devicesdk_heap_counter_get(const devicesdk_heap_counters_t *counters,
                                   const char *key) {
    if (!counters || !counters->get || !key) return 0;
    return counters->get(counters->ctx, key);
}

uint8_t devicesdk_heap_counter_inc(const devicesdk_heap_counters_t *counters,
                                   const char *key) {
    uint8_t value = devicesdk_heap_counter_get(counters, key);
    if (value < UINT8_MAX) value++;
    if (counters && counters->set && key) {
        counters->set(counters->ctx, key, value);
    }
    return value;
}

void devicesdk_heap_counters_reset(const devicesdk_heap_counters_t *counters) {
    if (!counters || !counters->set) return;
    counters->set(counters->ctx, "heap_low", 0);
    counters->set(counters->ctx, "heap_frag", 0);
}

bool devicesdk_heap_record_reduced_failure(
    const devicesdk_heap_counters_t *counters,
    volatile bool *reduced_attempt,
    uint8_t *out_count) {
    if (!reduced_attempt || !*reduced_attempt) return false;
    *reduced_attempt = false;
    const uint8_t next = devicesdk_heap_counter_inc(counters, "heap_frag");
    if (out_count) *out_count = next;
    return true;
}

void devicesdk_ws_retry_guard_mark_start(volatile bool *guard_done_on_start) {
    if (guard_done_on_start) *guard_done_on_start = true;
}

bool devicesdk_ws_retry_guard_should_guard(volatile bool *guard_done_on_start) {
    if (!guard_done_on_start) return true;
    if (*guard_done_on_start) {
        *guard_done_on_start = false;
        return false;
    }
    return true;
}

void devicesdk_ws_retry_guard_cancel_start(volatile bool *guard_done_on_start) {
    if (guard_done_on_start) *guard_done_on_start = false;
}
