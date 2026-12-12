---
"@devicesdk/server": minor
---

Accept and expose the optional `telemetry` object from the `device_connected`
handshake (uptime, free heap, RSSI, reset reason). Unknown telemetry fields are
ignored and a handshake without telemetry keeps working unchanged.
