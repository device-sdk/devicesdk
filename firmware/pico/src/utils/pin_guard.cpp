#include "pin_guard.h"

bool pin_reserved_for_cyw43(uint8_t pin) {
    return (pin >= 23 && pin <= 25) || pin == 29;
}
