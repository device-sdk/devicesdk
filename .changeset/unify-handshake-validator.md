---
"@devicesdk/core": patch
"@devicesdk/server": patch
"@devicesdk/simulation": patch
---

Unify the mandatory `device_connected` handshake validator on `@devicesdk/core`.

- The server now imports the shared core parser instead of keeping its own zod copy, and the wire envelope lets raw handshake payloads reach that parser. Rejection codes and error/close-reason messages stay byte-identical to the previous server validator, including advisory `limits`/`telemetry` passthrough and safe-integer bounds. `device_connected` frames with a `null` or array payload are now rejected with close code `4400` and `firmware_too_old` (previously they logged "Invalid device message" and left the socket open).
- The simulator validates its handshake through the same shared parser.
- A shared 36-case conformance table now runs against the core parser, the real server WebSocket handshake, and the simulator, and the existing core/server parity test remains on the same table.
