---
"@devicesdk/server": minor
---

Accept the optional `telemetry` object from the `device_connected` handshake
(uptime, free heap, RSSI, reset reason) and keep it in the parsed capability
matrix for diagnostics. Unknown fields are ignored, malformed telemetry is
dropped without rejecting the handshake, and handshakes without telemetry keep
working unchanged. The device status API does not expose it yet.
