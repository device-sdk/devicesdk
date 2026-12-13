#include <gtest/gtest.h>

extern "C" {
#include "ws_reconnect.h"
}

namespace {
constexpr uint32_t kNoJitter = 0;  // random % (base/5 + 1) == 0
}

TEST(WsReconnect, LadderGrowsOnConsecutiveFailedAttempts) {
    // The regression the 30 min outage exposed: failed connections report
    // DISCONNECTED without a CONNECTED, and each must advance the ladder.
    ws_reconnect_t st;
    ws_reconnect_init(&st);
    const uint32_t expected[] = {1000, 2000, 4000, 8000, 16000, 30000, 30000};
    for (uint32_t want : expected) {
        ws_reconnect_attempt_started(&st);
        EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
        EXPECT_EQ(ws_reconnect_delay(&st, kNoJitter), want);
    }
}

TEST(WsReconnect, DisconnectedThenClosedIsOneDrop) {
    ws_reconnect_t st;
    ws_reconnect_init(&st);
    ws_reconnect_connected(&st);
    EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
    EXPECT_FALSE(ws_reconnect_link_down(&st, WS_LINK_EV_CLOSED));
    EXPECT_EQ(st.retries, 1u);
    // A new attempt after the drop is a new failure.
    ws_reconnect_attempt_started(&st);
    EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
    EXPECT_EQ(st.retries, 2u);
    EXPECT_EQ(ws_reconnect_delay(&st, kNoJitter), 2000u);
}

TEST(WsReconnect, ClosedThenDisconnectedIsOneDrop) {
    ws_reconnect_t st;
    ws_reconnect_init(&st);
    ws_reconnect_connected(&st);
    EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_CLOSED));
    EXPECT_FALSE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
    EXPECT_EQ(st.retries, 1u);
}

TEST(WsReconnect, TwoConsecutiveDisconnectedWithoutAttemptAreTwoDrops) {
    // Defensive: without a CLOSED pair an event is never swallowed.
    ws_reconnect_t st;
    ws_reconnect_init(&st);
    ws_reconnect_connected(&st);
    EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
    EXPECT_TRUE(ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED));
    EXPECT_EQ(st.retries, 2u);
}

TEST(WsReconnect, ConnectedResetsTheLadder) {
    ws_reconnect_t st;
    ws_reconnect_init(&st);
    for (int i = 0; i < 4; i++) {
        ws_reconnect_attempt_started(&st);
        ws_reconnect_link_down(&st, WS_LINK_EV_DISCONNECTED);
    }
    EXPECT_EQ(st.retries, 4u);
    ws_reconnect_connected(&st);
    EXPECT_EQ(st.retries, 0u);
    EXPECT_EQ(ws_reconnect_delay(&st, kNoJitter), 1000u);
}

TEST(WsReconnect, FinishRestartDecision) {
    // Expected stop, auth stop, rate limit, suspended or with a pending timer:
    // never restart from FINISH.
    EXPECT_FALSE(ws_reconnect_finish_restart(true, false, false, false, 0, 0));
    EXPECT_FALSE(ws_reconnect_finish_restart(false, true, false, false, 0, 0));
    EXPECT_FALSE(ws_reconnect_finish_restart(false, false, true, false, 0, 0));
    EXPECT_FALSE(ws_reconnect_finish_restart(false, false, false, true, 0, 0));
    EXPECT_FALSE(ws_reconnect_finish_restart(false, false, false, false, 1, 0));
    EXPECT_FALSE(ws_reconnect_finish_restart(false, false, false, false, 0, 1));
    // An unexpected exit with nothing pending must be restarted.
    EXPECT_TRUE(ws_reconnect_finish_restart(false, false, false, false, 0, 0));
}

TEST(WsReconnect, AuthSuspensionCrossesOnce) {
    EXPECT_FALSE(ws_reconnect_auth_suspend(4, false));
    EXPECT_TRUE(ws_reconnect_auth_suspend(5, false));
    EXPECT_FALSE(ws_reconnect_auth_suspend(6, true));
}
