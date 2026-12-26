---
"@devicesdk/firmware-esp32": patch
---

`setGpioState(99, ...)` turns on the onboard LED of every ESP32 board. The firmware refused pin 99 before, so the first script of `devicesdk init` did nothing on an ESP32.
