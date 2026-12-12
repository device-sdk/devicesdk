#ifndef PIN_GUARD_H
#define PIN_GUARD_H

#include <stdint.h>

// Board-level pin policy for the Pico W / Pico 2 W.
//
// * GP23 (WL_ON), GP24 (WL_DATA) and GP25 (WL_CS) are wired to the CYW43439
//   wireless chip; driving them from a command fights the WiFi stack.
// * GP29 is the VSYS/3 sense input on the Pico W (ADC3) and is not a general
//   purpose pin; the board divider is attached to it.
// * Pin 99 is the onboard LED (CYW43 WL_GPIO0), accepted only by commands
//   that support it (GPIO/PWM on the LED is handled by the HAL).
//
// This mirrors the SDK validator (packages/core: PIN_MAX 99, SENSOR_PIN_MAX 28)
// so a command accepted by the server cannot silently hit a reserved pin here.
bool pin_reserved_for_cyw43(uint8_t pin);

// Pin 0..28 usable for GPIO/peripherals, or 99 for the onboard LED. Excludes
// the CYW43 pins and GP29.
bool pin_valid_for_gpio(uint8_t pin);

// Pin usable as an external peripheral pin (I2C/SPI/UART/PIO/sensors):
// 0..28 minus the CYW43 pins. Pin 99 is never a bus pin.
bool pin_valid_for_peripheral(uint8_t pin);

#endif // PIN_GUARD_H
