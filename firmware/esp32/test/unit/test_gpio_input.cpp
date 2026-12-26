#include <gtest/gtest.h>

extern "C" {
#include "gpio_input.h"
}

class GpioInputTest : public ::testing::Test {
protected:
    gpio_input_t input;
    uint32_t now = 1000;

    void SetUp() override { configure(INPUT_LEVEL_EVENTS | INPUT_BUTTON_EVENTS); }

    void configure(uint8_t events, uint16_t double_click_ms = 300) {
        memset(&input, 0, sizeof(input));
        input.config.pin = 4;
        input.config.events = events;
        input.config.debounce_ms = 10;
        input.config.double_click_ms = double_click_ms;
        input.config.long_press_ms = 600;
        gpio_input_poll(&input, true, now);
    }

    // Holds a level for some time and returns the events in it.
    uint8_t hold(bool level, uint32_t ms) {
        uint8_t events = 0;
        for (uint32_t end = now + ms; now < end;) {
            now += GPIO_INPUT_POLL_MS;
            events |= gpio_input_poll(&input, level, now);
        }
        return events;
    }
};

TEST_F(GpioInputTest, ReportsStableLevelsAndIgnoresNoise) {
    EXPECT_EQ(hold(true, 1000), 0);
    for (int i = 0; i < 20; i++) {
        EXPECT_EQ(hold(false, 5), 0);
        EXPECT_EQ(hold(true, 5), 0);
    }
    EXPECT_EQ(hold(false, 30), INPUT_EVENT_LOW);
    EXPECT_EQ(hold(true, 30), INPUT_EVENT_HIGH);
}

TEST_F(GpioInputTest, TellsClicksApart) {
    configure(INPUT_BUTTON_EVENTS);
    EXPECT_EQ(hold(false, 80), 0);
    EXPECT_EQ(hold(true, 250), 0);
    EXPECT_EQ(hold(true, 200), INPUT_EVENT_CLICK);

    hold(false, 80);
    hold(true, 100);
    hold(false, 80);
    EXPECT_EQ(hold(true, 1000), INPUT_EVENT_DOUBLE_CLICK);

    EXPECT_EQ(hold(false, 550), 0);
    EXPECT_EQ(hold(false, 5000), INPUT_EVENT_LONG_PRESS);
    EXPECT_EQ(hold(true, 1000), 0);
}

TEST_F(GpioInputTest, ReportsAClickAtOnceWithoutDoubleClicks) {
    configure(INPUT_BUTTON_EVENTS, 0);
    hold(false, 80);
    EXPECT_EQ(hold(true, 20), INPUT_EVENT_CLICK);
}

TEST_F(GpioInputTest, IgnoresAButtonHeldSinceTheStart) {
    memset(&input.seeded, 0, sizeof(input) - offsetof(gpio_input_t, seeded));
    gpio_input_poll(&input, false, now);
    EXPECT_EQ(hold(false, 2000), 0);
    EXPECT_EQ(hold(true, 1000), INPUT_EVENT_HIGH);
}

TEST_F(GpioInputTest, KeepsTheTableOfPins) {
    static gpio_input_t inputs[MAX_GPIO_INPUTS];
    input_config_t config = input.config;
    for (int pin = 0; pin < MAX_GPIO_INPUTS; pin++) {
        config.pin = pin;
        EXPECT_TRUE(gpio_input_set(inputs, &config));
        EXPECT_TRUE(gpio_input_set(inputs, &config));
    }
    config.pin = 40;
    EXPECT_FALSE(gpio_input_set(inputs, &config));
    input_config_t none = {};
    none.pin = 3;
    EXPECT_TRUE(gpio_input_set(inputs, &none));
    EXPECT_TRUE(gpio_input_set(inputs, &config));
}
