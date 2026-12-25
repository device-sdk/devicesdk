---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/simulation": minor
"@devicesdk/firmware-esp32": minor
"@devicesdk/docs": patch
---

Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
