---
"@devicesdk/core": minor
"@devicesdk/server": minor
---

Expose handshake telemetry in the device status API. Firmware may now include
`largest_free_block_bytes` next to `uptime_ms`, `free_heap_bytes`, `rssi_dbm`
and `reset_reason`, and `GET /v1/projects/:p/devices/:d/status` returns the
last handshake's `telemetry` object (live only, `null` until the device
reconnects; malformed telemetry is still dropped without rejecting the
handshake).
