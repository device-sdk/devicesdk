#include <gtest/gtest.h>

#include <cstdint>

#include "utils/pin_guard.h"

TEST(PinGuard, RejectsEveryCYW43Pin) {
    // Pico W / Pico 2 W: GP23-25 drive the wireless chip, GP29 is wired to it.
    for (uint8_t pin : {23, 24, 25, 29}) {
        EXPECT_TRUE(pin_reserved_for_cyw43(pin)) << "pin " << (int)pin;
    }
}

TEST(PinGuard, AllowsOrdinaryGPIOs) {
    for (uint8_t pin : {0, 1, 2, 4, 5, 10, 16, 20, 22, 26, 27, 28}) {
        EXPECT_FALSE(pin_reserved_for_cyw43(pin)) << "pin " << (int)pin;
    }
    // Above the Pico header: not reserved by this helper (other validation
    // rejects pins that do not exist on the board).
    EXPECT_FALSE(pin_reserved_for_cyw43(30));
    EXPECT_FALSE(pin_reserved_for_cyw43(255));
}
