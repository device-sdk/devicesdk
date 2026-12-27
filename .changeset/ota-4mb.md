---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": minor
"@devicesdk/core": patch
"@devicesdk/docs": patch
---

The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

`devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.
