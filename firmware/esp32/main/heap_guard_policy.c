#include "heap_guard_policy.h"

#include <limits.h>

devicesdk_heap_decision_t devicesdk_heap_guard_decide(
    const devicesdk_heap_guard_input_t *in) {
    if (!in) return DEVICESDK_HEAP_DEGRADED;
    const uint32_t min_largest =
        in->stage == DEVICESDK_HEAP_STAGE_OTA_DOWNLOAD
            ? in->ota_min_largest
            : in->min_largest;
    if (in->free_heap >= in->min_free && in->largest >= min_largest) {
        return DEVICESDK_HEAP_OK;
    }
    if (in->stage == DEVICESDK_HEAP_STAGE_TLS_CONNECT &&
        in->free_heap >= in->min_free + in->tls_free_margin &&
        in->largest >= in->ota_min_largest &&
        in->reduced_failures < in->max_reduced_failures) {
        return DEVICESDK_HEAP_ALLOW_REDUCED;
    }
    const uint32_t next_low =
        in->heap_low_count < UINT8_MAX ? in->heap_low_count + 1 : UINT8_MAX;
    if (next_low <= in->max_low_restarts) {
        return DEVICESDK_HEAP_RESTART;
    }
    return DEVICESDK_HEAP_DEGRADED;
}
