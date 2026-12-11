---
"@devicesdk/firmware-esp32": patch
---

Point the ESP32-C61 default LED pin at GPIO 8, where the ESP32-C61-DevKitC-1
wires its addressable RGB LED, so the boot blink codes and remote control on
virtual pin 99 actually light the onboard LED. Only the esp32c61 default
changes; the ESP32 (GPIO 2) and ESP32-C3 (GPIO 8) targets are untouched.
