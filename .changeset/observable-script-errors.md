---
"@devicesdk/server": minor
"@devicesdk/cli": minor
---

Make script errors observable: failures in the bundle import, onDeviceConnect,
onMessage, onCron and inter-device RPC are persisted to `device_logs` (message
plus up to five path-free stack frames, rate limited to 10 lines per second per
device with a suppression summary) and the last one is stored on the device as
`last_error` (`{message, kind, at}`). `GET /v1/.../devices/:deviceId/status`,
the watcher `status` event, MCP `devicesdk_device_status` / `devicesdk_diagnostics`
and `devicesdk status` (human and `--json`) now expose it.
