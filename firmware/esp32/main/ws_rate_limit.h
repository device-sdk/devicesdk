#ifndef WS_RATE_LIMIT_H
#define WS_RATE_LIMIT_H

#include <stdint.h>

/**
 * Server `rate_limit.retry_after` (seconds) -> reconnect delay (ms).
 *
 * Clamped to [1 s, 1 h]: zero/negative/NaN would retry immediately (a hot
 * loop against a rate limiter) and a hostile value would park the device for
 * days. Pure so it is host-testable.
 */
static inline uint32_t ws_retry_after_ms(double seconds) {
    if (!(seconds >= 1.0)) seconds = 1.0;
    if (seconds > 3600.0) seconds = 3600.0;
    return (uint32_t)(seconds * 1000.0);
}

#endif // WS_RATE_LIMIT_H
