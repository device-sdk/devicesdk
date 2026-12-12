#include "backoff.h"

uint32_t wifi_backoff_delay_ms(uint32_t retry_count, uint32_t random) {
    uint32_t base_ms = (retry_count >= 5) ? 30000 : (1000U << retry_count);
    return base_ms + (random % (base_ms / 5 + 1));
}

uint32_t ws_reconnect_delay_ms(uint32_t retry_count, uint32_t random) {
    uint32_t base_ms = (retry_count >= 5) ? 30000 : (1000U << retry_count);
    return base_ms + (random % (base_ms / 5 + 1));
}

uint32_t auth_suspend_delay_ms(uint32_t consecutive_auth_failures) {
    if (consecutive_auth_failures < WS_AUTH_FAILURE_THRESHOLD) return 0;

    // 30 min for the first probe past the threshold, doubling up to 6 h.
    const uint32_t base_ms = 30U * 60U * 1000U;
    const uint32_t cap_ms = 6U * 60U * 60U * 1000U;
    uint32_t doublings = consecutive_auth_failures - WS_AUTH_FAILURE_THRESHOLD;
    if (doublings > 4) doublings = 4;  // 30m * 2^4 = 8h -> capped at 6h
    uint32_t delay_ms = base_ms << doublings;
    return delay_ms > cap_ms ? cap_ms : delay_ms;
}
