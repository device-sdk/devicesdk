---
"@devicesdk/core": minor
---

Allow firmware to include optional boot `telemetry` (uptime, free heap, RSSI,
reset reason) in the `device_connected` handshake. The field is additive and
omitted when not supplied, so existing servers and emitters are unaffected.
