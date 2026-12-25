#include <gtest/gtest.h>

extern "C" {
#include "failsafe.h"
}

class FailsafeTest : public ::testing::Test {
protected:
    failsafe_t state;

    void SetUp() override {
        memset(&state, 0, sizeof(state));
        failsafe_config_t config = {};
        config.timeout_ms = 30000;
        config.count = 1;
        config.outputs[0] = {4, false};
        failsafe_configure(&state, &config, 1000);
    }
};

TEST_F(FailsafeTest, DoesNothingWithoutOutputs) {
    failsafe_config_t none = {};
    none.timeout_ms = 1000;
    failsafe_configure(&state, &none, 0);
    EXPECT_FALSE(failsafe_poll(&state, false, 1000000));
}

TEST_F(FailsafeTest, FiresOncePerOutage) {
    EXPECT_FALSE(failsafe_poll(&state, true, 100000));
    EXPECT_FALSE(failsafe_poll(&state, true, 106000));
    EXPECT_FALSE(failsafe_poll(&state, false, 106050));
    EXPECT_FALSE(failsafe_poll(&state, false, 135950));
    EXPECT_TRUE(failsafe_poll(&state, false, 136000));
    EXPECT_FALSE(failsafe_poll(&state, false, 200000));

    // The server comes back and goes away again.
    EXPECT_FALSE(failsafe_poll(&state, true, 300000));
    EXPECT_FALSE(failsafe_poll(&state, true, 306000));
    EXPECT_FALSE(failsafe_poll(&state, false, 330000));
    EXPECT_TRUE(failsafe_poll(&state, false, 336000));
}

TEST_F(FailsafeTest, ShortConnectionsDoNotPostponeTheOutputs) {
    uint32_t now = 1000;
    bool fired = false;
    while (now < 40000) {
        fired = fired || failsafe_poll(&state, true, now);
        fired = fired || failsafe_poll(&state, false, now + 2000);
        now += 4000;
    }
    EXPECT_TRUE(fired);
}

TEST_F(FailsafeTest, NeverFiresWhileConnected) {
    for (uint32_t now = 1000; now < 200000; now += 50) {
        EXPECT_FALSE(failsafe_poll(&state, true, now));
    }
}

TEST_F(FailsafeTest, ANewConfigurationStartsTheCountAgain) {
    failsafe_config_t config = state.config;
    EXPECT_FALSE(failsafe_poll(&state, false, 30000));
    failsafe_configure(&state, &config, 30000);
    EXPECT_FALSE(failsafe_poll(&state, false, 59000));
    EXPECT_TRUE(failsafe_poll(&state, false, 60000));
}

TEST_F(FailsafeTest, SurvivesTheClockWrappingAround) {
    failsafe_config_t config = state.config;
    failsafe_configure(&state, &config, 0xFFFFF000u);
    EXPECT_FALSE(failsafe_poll(&state, false, 100));
    EXPECT_TRUE(failsafe_poll(&state, false, 0xFFFFF000u + 30000u));
}
