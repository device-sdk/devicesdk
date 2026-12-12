#include "pin_guard.h"

bool pin_reserved_for_cyw43(uint8_t pin) {
    // GP29 is the VSYS sense line, not physically free either.
    return (pin >= 23 && pin <= 25) || pin == 29;
}

bool pin_valid_for_gpio(uint8_t pin) {
    if (pin == 99) return true;  // onboard LED (WL_GPIO0)
    return pin <= 28 && !pin_reserved_for_cyw43(pin);
}

bool pin_valid_for_peripheral(uint8_t pin) {
    return pin <= 28 && !pin_reserved_for_cyw43(pin);
}
