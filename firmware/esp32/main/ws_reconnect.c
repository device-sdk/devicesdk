#include "ws_reconnect.h"

#include "backoff.h"

#define WS_RECONNECT_MAX_RETRIES 100
#define WS_AUTH_MAX_FAILURES 5

void ws_reconnect_init(ws_reconnect_t *st) {
    st->retries = 0;
    st->last = WS_LINK_EV_NONE;
}

void ws_reconnect_connected(ws_reconnect_t *st) {
    st->retries = 0;
    st->last = WS_LINK_EV_CONNECTED;
}

void ws_reconnect_attempt_started(ws_reconnect_t *st) {
    // A new attempt separates two drops: a down event after this is new even
    // if the previous event was the opposite kind of down report.
    if (st->last == WS_LINK_EV_DISCONNECTED || st->last == WS_LINK_EV_CLOSED) {
        st->last = WS_LINK_EV_NONE;
    }
}

bool ws_reconnect_link_down(ws_reconnect_t *st, ws_link_event_t event) {
    if (event != WS_LINK_EV_DISCONNECTED && event != WS_LINK_EV_CLOSED) {
        return false;
    }
    bool duplicate = (st->last == WS_LINK_EV_DISCONNECTED &&
                      event == WS_LINK_EV_CLOSED) ||
                     (st->last == WS_LINK_EV_CLOSED &&
                      event == WS_LINK_EV_DISCONNECTED);
    st->last = event;
    if (duplicate) return false;
    if (st->retries < WS_RECONNECT_MAX_RETRIES) st->retries++;
    return true;
}

uint32_t ws_reconnect_delay(const ws_reconnect_t *st, uint32_t random) {
    uint32_t index = st->retries > 0 ? st->retries - 1 : 0;
    return wifi_backoff_delay_ms(index, random);
}

bool ws_reconnect_finish_restart(bool stop_by_us, bool auth_stop_pending,
                                 bool rate_limit_stop_pending,
                                 bool auth_suspended, uint32_t auth_retry_at_ms,
                                 uint32_t rate_limit_at_ms) {
    if (stop_by_us || auth_stop_pending || rate_limit_stop_pending) return false;
    if (auth_suspended) return false;
    if (auth_retry_at_ms != 0 || rate_limit_at_ms != 0) return false;
    return true;
}

bool ws_reconnect_auth_suspend(int failures, bool already_suspended) {
    return !already_suspended && failures >= WS_AUTH_MAX_FAILURES;
}
