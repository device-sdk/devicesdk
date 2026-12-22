---
"@devicesdk/core": patch
"@devicesdk/cli": patch
"@devicesdk/server": patch
---

Bound the handshake `limits` and `telemetry` objects to serialized UTF-8 byte budgets (`MAX_HANDSHAKE_LIMITS_BYTES` 1024, `MAX_HANDSHAKE_TELEMETRY_BYTES` 2048), keeping known fields and dropping excess unknown extras instead of rejecting the device. Add a shared `WS_MAX_PAYLOAD_BYTES` (64 KiB) receive cap to the Bun server (`maxPayloadLength`) and `devicesdk dev` (`maxPayload`).
