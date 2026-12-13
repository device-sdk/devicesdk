#ifndef WS_RECONNECT_H
#define WS_RECONNECT_H

#include <stdbool.h>
#include <stdint.h>

/**
 * Pure reconnect policy for the device-side WebSocket.
 *
 * esp_websocket_client 1.6.0 reports a *live* link going away as DISCONNECTED
 * (and, with enable_close_reconnect, also CLOSED for the same drop), while a
 * connection attempt that never completed reports DISCONNECTED only. The
 * counter must advance for every failed attempt but only once per drop, or the
 * backoff stops growing during a long outage and the device retries every
 * second. Keeping the decision out of devicesdk_main.c makes the sequence
 * CONNECTED / DISCONNECTED / CLOSED / FINISH / failed attempts / 401 testable.
 */

typedef enum {
    WS_LINK_EV_NONE = 0,
    WS_LINK_EV_CONNECTED,
    WS_LINK_EV_DISCONNECTED,
    WS_LINK_EV_CLOSED,
} ws_link_event_t;

typedef struct {
    uint32_t retries;      // failed attempts since the last successful connect
    ws_link_event_t last;  // last link event the client reported
} ws_reconnect_t;

void ws_reconnect_init(ws_reconnect_t *st);

/** A connection completed its handshake: reset the ladder. */
void ws_reconnect_connected(ws_reconnect_t *st);

/** Each connect attempt starts: a following down event is a new failure. */
void ws_reconnect_attempt_started(ws_reconnect_t *st);

/**
 * Reports a link-down event. Returns true when this event starts a new drop
 * (the caller must advance the backoff), false for the second report of the
 * same drop (DISCONNECTED + CLOSED without a new attempt in between).
 */
bool ws_reconnect_link_down(ws_reconnect_t *st, ws_link_event_t event);

/** Next delay in ms for the current retry count (1,2,4,8,16,~30 s + jitter). */
uint32_t ws_reconnect_delay(const ws_reconnect_t *st, uint32_t random);

/** Whether an unexpected FINISH must schedule a restart. */
bool ws_reconnect_finish_restart(bool stop_by_us, bool auth_stop_pending,
                                 bool rate_limit_stop_pending,
                                 bool auth_suspended, uint32_t auth_retry_at_ms,
                                 uint32_t rate_limit_at_ms);

/** Whether the consecutive 401 count suspends reconnects (true on crossing). */
bool ws_reconnect_auth_suspend(int failures, bool already_suspended);

#endif // WS_RECONNECT_H
