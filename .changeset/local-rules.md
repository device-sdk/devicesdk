---
"@devicesdk/core": minor
"@devicesdk/server": minor
"@devicesdk/simulation": minor
"@devicesdk/cli": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/firmware-pico": minor
"@devicesdk/docs": patch
---

Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.
