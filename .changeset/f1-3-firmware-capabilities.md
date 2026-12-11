---
"@devicesdk/core": minor
"@devicesdk/server": minor
---

Devices now negotiate capabilities in the connection handshake. The first frame
(`device_connected`) must announce `protocol`, `firmware_version`,
`device_type`, `capabilities` (the command types the firmware implements) and
`limits`; the server persists that matrix, exposes it through the device status
API and watcher events, and fails commands the firmware did not announce with a
`command_not_supported` error before they hit the 5 second timeout. Firmware
without the handshake is rejected on connect with close code 4400 and a
"firmware too old: reflash" log line; legacy compatibility is intentionally
dropped, so reflash ESP32/Pico devices once.
