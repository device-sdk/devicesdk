---
"@devicesdk/core": patch
---

Align the public contract with the self-hosted server:

- `PROJECT_ID_REGEX`/`DEVICE_ID_REGEX` now match the server's slug schema
  (`^[a-z][a-z0-9-]{0,35}$`, 1..36 chars) instead of the old cloud-era 3..64,
  and `asProjectId`/`asDeviceId` throw a consistent, documented error (a
  `TypeError` for non-strings).
- `RemoteDevices` is exported again so users can type inter-device RPC maps;
  `onAlarm` remains a lifecycle method excluded from the remote interface
  (the server blocks it from RPC).
- The docs no longer promise an offline command queue: the runtime does not
  queue commands, so void sends throw and response-awaiting sends reject while
  the device is disconnected. Remote RPC invocations are documented as running
  outside the per-device serialized event queue.
