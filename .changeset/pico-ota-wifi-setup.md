---
"@devicesdk/firmware-pico": minor
"@devicesdk/firmware-esp32": patch
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.
