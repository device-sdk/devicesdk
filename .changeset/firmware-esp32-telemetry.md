---
"@devicesdk/firmware-esp32": minor
---

Report boot telemetry in the `device_connected` handshake, matching the Pico
firmware: `payload.telemetry` now carries `uptime_ms`, `free_heap_bytes`,
`largest_free_block_bytes`, `rssi_dbm` and `reset_reason`. The reset reason
uses the shared vocabulary (`power_on`, `watchdog`, `task_wdt`, `panic`,
`brownout`, `command_reboot`, ...); an operator-requested reboot is recorded in
NVS before the reset so it is not reported as a crash. The object is additive,
fits the existing 1024-byte handshake buffer and is covered by host tests.
