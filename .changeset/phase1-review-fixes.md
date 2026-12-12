---
"@devicesdk/core": patch
"@devicesdk/cli": patch
"@devicesdk/server": patch
"@devicesdk/docs": patch
---

Post-review fixes for the harness, `devicesdk test` and the typecheck gate.

- Device command arguments are validated by one shared module
  (`@devicesdk/core`) used by both the production sender and the fake harness
  device: pins 0..99 (sensors 0..28), I2C bus/address/bytes, PWM duty/frequency,
  WS2812 pixels, UART/SPI settings, ROM/model. A script that passes
  `devicesdk test` can no longer fail only on real hardware; a parity test runs
  the same valid/invalid cases through both.
- `devicesdk test` now runs every device (and its scenario module) in a separate
  child process with a hard timeout (`--timeout`, default 20 s), process-group
  kill and explicit `process.exit` after reporting. A synchronous infinite loop
  no longer hangs the CLI/CI.
- `console.*` serialization is shared with the server (`JSON.stringify(args)`),
  so harness logs match production.
- Harness handler errors are recorded in `h.errors` and do not abort other
  crons or the connection; concurrent `message()` calls are serialized FIFO;
  command timeouts use the server's message and default below the step timeout;
  scenarios can set `commandTimeoutMs`.
- `build`/`deploy` generate `devicesdk-env.d.ts` before typechecking (and the
  generated tsconfig includes it); tsconfig option errors are reported as
  diagnostics.
- Added regression tests for typecheck failure before upload, init scaffolding
  (scenario, scripts, TypeScript), `test --json` exit code 7, cron-parser
  parity with the server, the shared log format and KV seed limits.
