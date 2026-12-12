#include <gtest/gtest.h>

#include <cstdint>

#include "utils/pin_guard.h"

TEST(PinGuard, RejectsEveryReservedPin) {
    // Pico W / Pico 2 W: GP23-25 drive the wireless chip; GP29 is the VSYS
    // sense input and is not a general purpose pin.
    for (uint8_t pin : {23, 24, 25, 29}) {
        EXPECT_TRUE(pin_reserved_for_cyw43(pin)) << "pin " << (int)pin;
        EXPECT_FALSE(pin_valid_for_peripheral(pin)) << "pin " << (int)pin;
        EXPECT_FALSE(pin_valid_for_gpio(pin)) << "pin " << (int)pin;
    }
}

TEST(PinGuard, GpioAllowsZeroTo28AndTheOnboardLed) {
    for (uint8_t pin : {0, 1, 2, 4, 5, 10, 16, 20, 22, 26, 27, 28}) {
        EXPECT_TRUE(pin_valid_for_gpio(pin)) << "pin " << (int)pin;
        EXPECT_TRUE(pin_valid_for_peripheral(pin)) << "pin " << (int)pin;
    }
    EXPECT_TRUE(pin_valid_for_gpio(99));       // onboard LED
    EXPECT_FALSE(pin_valid_for_peripheral(99)); // never a bus pin
}

TEST(PinGuard, RejectsPinsAboveTheBoardRange) {
    for (uint8_t pin : {30, 31, 50, 98, 100, 255}) {
        EXPECT_FALSE(pin_valid_for_gpio(pin)) << "pin " << (int)pin;
        EXPECT_FALSE(pin_valid_for_peripheral(pin)) << "pin " << (int)pin;
    }
}
