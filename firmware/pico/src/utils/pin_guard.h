#ifndef PIN_GUARD_H
#define PIN_GUARD_H

#include <stdint.h>

// GPIOs wired to the CYW43439 wireless chip on the Pico W / Pico 2 W:
// GP23 (WL_ON), GP24 (WL_DATA), GP25 (WL_CS) and GP29 (WL_CLK / VSYS sense).
// Driving them from a command (GPIO, PWM, I2C, SPI, UART, PIO) fights the WiFi
// stack, so commands targeting them are rejected with a command_error instead
// of being applied. On the non-W Pico these do not exist at all.
bool pin_reserved_for_cyw43(uint8_t pin);

#endif // PIN_GUARD_H
