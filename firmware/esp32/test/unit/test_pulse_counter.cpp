#include <gtest/gtest.h>

#include "pulse_counter.h"

class PulseCounterTest : public ::testing::Test {
protected:
    pulse_counter_t counters[MAX_PULSE_COUNTERS] = {};
    pulse_counter_t counter = {};
    uint32_t now = 1000;

    static pulse_counter_config_t contact(uint8_t pin, pulse_edge_t edge, uint32_t debounce_us) {
        pulse_counter_config_t config = {};
        config.pin = pin;
        config.edge = edge;
        config.debounce_us = debounce_us;
        return config;
    }
    static pulse_counter_config_t encoder(uint8_t pin, uint8_t pin_b) {
        pulse_counter_config_t config = {};
        config.pin = pin;
        config.pin_b = pin_b;
        config.encoder = true;
        return config;
    }
    void start(const pulse_counter_config_t &config, bool a, bool b = false) {
        pulse_counter_start(&counter, &config, a, b, now, now / 1000);
    }
    void edge(uint32_t after_us, bool a, bool b = false) {
        now += after_us;
        pulse_counter_on_edge(&counter, a, b, now);
    }
    // Takes the slot as the HAL does.
    const char *take(const pulse_counter_config_t &config) {
        const char *error = nullptr;
        pulse_counter_t *slot = pulse_counter_slot(counters, &config, &error);
        if (slot) pulse_counter_start(slot, &config, false, false, 0, 0);
        return error;
    }
};

TEST_F(PulseCounterTest, CountsEveryInterruptWithoutDebounce) {
    start(contact(4, PULSE_EDGE_RISING, 0), false);
    for (int i = 0; i < 1000; i++) edge(10, true);
    EXPECT_EQ(counter.count, 1000);
    EXPECT_FALSE(pulse_counter_needs_every_edge(&counter.config));
}

TEST_F(PulseCounterTest, AContactThatBouncesCountsOnce) {
    start(contact(4, PULSE_EDGE_FALLING, 5000), true);
    for (int press = 0; press < 3; press++) {
        edge(200000, false);  // closes, and bounces
        edge(100, true);
        edge(300, false);
        edge(80000, true);  // opens, and bounces: falling edges that are not a press
        edge(200, false);
        edge(400, true);
    }
    EXPECT_EQ(counter.count, 3);
    EXPECT_TRUE(pulse_counter_needs_every_edge(&counter.config));
}

TEST_F(PulseCounterTest, ABounceFasterThanTheInterruptStillCounts) {
    start(contact(4, PULSE_EDGE_FALLING, 5000), true);
    edge(200000, true);  // the pin is already high again when the interrupt reads it
    edge(100, false);
    EXPECT_EQ(counter.count, 1);
}

TEST_F(PulseCounterTest, BothEdgesCountTwicePerPulse) {
    start(contact(4, PULSE_EDGE_BOTH, 1000), false);
    edge(0, true);
    edge(5000, false);
    EXPECT_EQ(counter.count, 2);
}

TEST_F(PulseCounterTest, TheClockCanWrapAround) {
    now = 0xFFFFF000u;
    start(contact(4, PULSE_EDGE_FALLING, 5000), true);
    edge(6000, false);
    edge(6000, true);
    edge(6000, false);
    EXPECT_EQ(counter.count, 2);
}

TEST_F(PulseCounterTest, AnEncoderCountsBothWays) {
    start(encoder(4, 5), false, false);
    const bool forward[4][2] = {{false, true}, {true, true}, {true, false}, {false, false}};
    for (int turn = 0; turn < 5; turn++) {
        for (auto &step : forward) edge(100, step[0], step[1]);
    }
    EXPECT_EQ(counter.count, 20);
    for (int turn = 0; turn < 7; turn++) {
        for (int i = 2; i >= -1; i--) edge(100, forward[(i + 4) % 4][0], forward[(i + 4) % 4][1]);
    }
    EXPECT_EQ(counter.count, -8);
}

TEST_F(PulseCounterTest, AnEncoderThatBouncesDoesNotDrift) {
    start(encoder(4, 5), false, false);
    edge(10, false, true);
    edge(10, false, false);
    edge(10, false, true);
    EXPECT_EQ(counter.count, 1);
    edge(10, false, true);  // nothing moved
    edge(10, true, false);  // two steps at once
    EXPECT_EQ(counter.count, 1);
}

TEST_F(PulseCounterTest, PinsBelongToOneCounter) {
    EXPECT_EQ(take(encoder(4, 5)), nullptr);
    EXPECT_NE(take(contact(5, PULSE_EDGE_RISING, 0)), nullptr);
    EXPECT_NE(take(encoder(6, 5)), nullptr);
    EXPECT_NE(take(encoder(6, 4)), nullptr);
    EXPECT_EQ(take(contact(4, PULSE_EDGE_RISING, 0)), nullptr);  // replaces the encoder
    EXPECT_EQ(take(contact(5, PULSE_EDGE_RISING, 0)), nullptr);
    for (uint8_t pin = 10; pin < 16; pin++) {
        EXPECT_EQ(take(contact(pin, PULSE_EDGE_RISING, 0)), nullptr);
    }
    EXPECT_STREQ(take(contact(20, PULSE_EDGE_RISING, 0)), "Too many counters (8 at most)");
    EXPECT_EQ(take(contact(10, PULSE_EDGE_FALLING, 0)), nullptr);
}

TEST_F(PulseCounterTest, RecognisesTheSameConfiguration) {
    auto config = contact(4, PULSE_EDGE_FALLING, 5000);
    auto other = config;
    EXPECT_TRUE(pulse_counter_same_config(&config, &other));
    other.debounce_us = 1;
    EXPECT_FALSE(pulse_counter_same_config(&config, &other));
}
