---
"@devicesdk/core": minor
---

Add shared engine-convergence helpers to `@devicesdk/core`:

- `parseDeviceHandshake`, `handshakeRejectionMessage`, `WS_CLOSE_FIRMWARE_TOO_OLD`
  and the handshake matrix/result types for runtime adapters that need the same
  mandatory `device_connected` validation as the server (no zod dependency).
- `armCronTimer`, `CRON_REARM_FLOOR_MS`, `cronRearmTarget`, `cronTimerDelay`
  and the timer handle/options types for adapters: long delays hop in 32-bit-safe
  chunks and past/equal fire times are floored to a 1 second re-arm.
- `DEFAULT_COMMAND_TIMEOUT_MS` (5000) and `DEFAULT_MAX_PENDING_COMMANDS` (100)
  exported from `@devicesdk/core/engine` so adapter fallbacks share the engine
  defaults instead of duplicating literals.
- `defaultCommandResponse` plus `DEFAULT_TEMPERATURE_CELSIUS` (21.5),
  `DEFAULT_DHT_HUMIDITY_PCT` (45), `DEFAULT_ANALOG_READ` (2048) and
  `DEFAULT_ONEWIRE_ROM` (`28FF641E8D3C4A41`) for shared simulators and the
  headless harness. The simulation UI and harness now use the same deterministic
  defaults: 21.5°C temperature, 45% relative humidity, 2048 analog midpoint,
  and no random jitter. The simulator also handles and announces
  `set_pin_config` (acknowledged with the shared default response).
