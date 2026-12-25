---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/server": minor
"@devicesdk/simulation": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/docs": patch
---

Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.
