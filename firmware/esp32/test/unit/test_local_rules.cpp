#include <gtest/gtest.h>

extern "C" {
#include "local_rules.h"
}

static bool s_outputs[100];
static uint16_t s_analog;
static int s_changes;

static uint16_t read_analog(uint8_t) { return s_analog; }
static bool output_is_high(uint8_t pin) { return s_outputs[pin]; }
static void set_output(uint8_t pin, bool high) { s_outputs[pin] = high; }
static void changed(uint8_t, uint8_t, bool) { s_changes++; }
static const local_rules_io_t kIo = {read_analog, output_is_high, set_output, changed};

class LocalRulesTest : public ::testing::Test {
protected:
    local_rules_t state;
    local_rules_config_t config = {};
    uint32_t now = 1000;
    bool level = true;
    bool connected = false;

    void SetUp() override {
        memset(s_outputs, 0, sizeof(s_outputs));
        s_analog = 0;
        s_changes = 0;
    }

    local_rule_t &add(uint8_t when, uint8_t set_state) {
        local_rule_t &rule = config.rules[config.count++];
        rule.when_pin = 4;
        rule.when = when;
        rule.pull = 1;
        rule.set_pin = 5;
        rule.set_state = set_state;
        return rule;
    }

    void start() { local_rules_configure(&state, &config); }

    void run(uint32_t ms) {
        for (uint32_t end = now + ms; now < end;) {
            now += GPIO_INPUT_POLL_MS;
            for (uint32_t i = 0; i < config.count; i++) {
                if (!rule_is_analog(&config.rules[i])) local_rule_watch(&state, i, level, now);
            }
            local_rules_run(&state, &kIo, connected, now);
        }
    }

    void press(uint32_t ms) {
        level = false;
        run(ms);
        level = true;
        run(20);
    }
};

TEST_F(LocalRulesTest, AClickTogglesAnOutputAtOnce) {
    add(INPUT_EVENT_CLICK, RULE_SET_TOGGLE);
    start();
    run(100);
    press(80);
    EXPECT_TRUE(s_outputs[5]);
    press(80);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_EQ(s_changes, 2);
}

TEST_F(LocalRulesTest, RulesOnTheSameButtonDoNotMix) {
    add(INPUT_EVENT_CLICK, RULE_SET_HIGH);
    add(INPUT_EVENT_DOUBLE_CLICK, RULE_SET_LOW).set_pin = 6;
    add(INPUT_EVENT_LONG_PRESS, RULE_SET_HIGH).set_pin = 7;
    start();
    s_outputs[6] = true;
    run(100);
    press(80);
    press(80);
    run(500);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_FALSE(s_outputs[6]);
    press(700);
    run(500);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_TRUE(s_outputs[7]);
}

TEST_F(LocalRulesTest, AnOutputGoesBackAfterItsTime) {
    add(INPUT_EVENT_LOW, RULE_SET_HIGH).for_ms = 5000;
    start();
    run(100);
    press(50);
    EXPECT_TRUE(s_outputs[5]);
    run(3000);
    press(50);  // Starts the time again
    run(4000);
    EXPECT_TRUE(s_outputs[5]);
    run(1000);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_EQ(s_changes, 3);
}

TEST_F(LocalRulesTest, ALevelAtTheStartCounts) {
    add(INPUT_EVENT_LOW, RULE_SET_HIGH);
    add(INPUT_EVENT_HIGH, RULE_SET_LOW);
    start();
    level = false;
    run(50);
    EXPECT_TRUE(s_outputs[5]);
    level = true;
    run(50);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_EQ(s_changes, 2);
}

TEST_F(LocalRulesTest, AnalogRulesActOnceForEachCrossing) {
    local_rule_t &on = add(RULE_WHEN_BELOW, RULE_SET_HIGH);
    on.level = 1000;
    local_rule_t &off = add(RULE_WHEN_ABOVE, RULE_SET_LOW);
    off.level = 2000;
    s_analog = 900;
    start();
    run(3000);
    EXPECT_TRUE(s_outputs[5]);
    s_analog = 1500;
    run(3000);
    EXPECT_TRUE(s_outputs[5]);
    s_analog = 2100;
    run(3000);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_EQ(s_changes, 2);
}

TEST_F(LocalRulesTest, OfflineRulesWaitForTheServerToGoAway) {
    add(INPUT_EVENT_CLICK, RULE_SET_HIGH).only_offline = 1;
    local_rule_t &cold = add(RULE_WHEN_BELOW, RULE_SET_HIGH);
    cold.level = 1000;
    cold.set_pin = 6;
    cold.only_offline = 1;
    connected = true;
    start();
    run(2000);
    press(80);
    EXPECT_EQ(s_changes, 0);
    connected = false;
    run(2000);
    EXPECT_FALSE(s_outputs[5]);
    EXPECT_TRUE(s_outputs[6]);
    press(80);
    EXPECT_TRUE(s_outputs[5]);
}
