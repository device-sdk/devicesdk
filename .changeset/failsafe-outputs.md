---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/server": minor
"@devicesdk/simulation": patch
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/docs": patch
---

Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.
