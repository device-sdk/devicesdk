#ifndef DEVICESDK_BACKOFF_H
#define DEVICESDK_BACKOFF_H

#include <cstdint>

// Exponential backoff: 1s, 2s, 4s, 8s, 16s, then capped at 30s, plus up to
// ~20% jitter. `random` is caller-provided (get_rand_32()) so the pure math is
// host-testable without linking the pico-sdk.
uint32_t wifi_backoff_delay_ms(uint32_t retry_count, uint32_t random);

// WebSocket reconnect delay after a dropped/rejected connection:
// 1s, 2s, 4s, 8s, 16s, capped at 30s, plus up to ~20% jitter. Same curve as
// the WiFi link so a dead server is not hammered once per second forever.
uint32_t ws_reconnect_delay_ms(uint32_t retry_count, uint32_t random);

// Consecutive HTTP 401 handshake rejections after which the device stops
// probing on every cycle. Below the threshold this returns 0 (normal
// reconnect backoff applies).
static constexpr uint32_t WS_AUTH_FAILURE_THRESHOLD = 5;

// Delay before the next probe once the 401 threshold is reached: 30 min,
// doubling per extra failure, capped at 6 h. A device re-flashed or a token
// restored server-side recovers on the next probe instead of staying dead
// for the rest of its uptime.
uint32_t auth_suspend_delay_ms(uint32_t consecutive_auth_failures);

#endif // DEVICESDK_BACKOFF_H
