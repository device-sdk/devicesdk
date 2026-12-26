---
"@devicesdk/core": patch
"@devicesdk/cli": patch
---

`console.error("...", error)` in a device script now writes the message of the error to the device log instead of `{}`. `devicesdk test --timeout` has an effect. The `AGENTS.md` that `devicesdk init` writes and the one in `@devicesdk/core` match what the server and the boards do. The pin types of the ESP32 boards leave out the pins that the firmware refuses, and have the right LED and analog pins of the ESP32-C61.
