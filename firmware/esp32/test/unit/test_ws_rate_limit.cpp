#include <gtest/gtest.h>

#include <cmath>

extern "C" {
#include "ws_rate_limit.h"
}

TEST(WsRateLimit, KeepsSaneValues) {
    EXPECT_EQ(ws_retry_after_ms(2.0), 2000u);
    EXPECT_EQ(ws_retry_after_ms(0.5), 1000u);  // sub-second clamps to 1 s
    EXPECT_EQ(ws_retry_after_ms(0.0), 1000u);
    EXPECT_EQ(ws_retry_after_ms(-5.0), 1000u);
}

TEST(WsRateLimit, ClampsHostileValues) {
    EXPECT_EQ(ws_retry_after_ms(86400.0), 3600u * 1000u);
    EXPECT_EQ(ws_retry_after_ms(1e12), 3600u * 1000u);
}

TEST(WsRateLimit, HandlesNaN) {
    EXPECT_EQ(ws_retry_after_ms(NAN), 1000u);
}
