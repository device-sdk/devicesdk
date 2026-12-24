# Device engine

`@devicesdk/core/engine` is the shared in-process device runtime used by the
server, `devicesdk test`, MCP `devicesdk_simulate` and `devicesdk dev`.

## Public surface

- `DeviceEngine` + `EngineOptions`: one device session (FIFO dispatch, console
  capture, cron schedule, KV rules, RPC depth, command ids/validation/
  timeouts, state/log/error sink).
- Ports in `ports.ts`: `EngineTransport`, `EngineStorage`, `EngineClock`,
  `EngineLogger`, `EngineSink`, `EngineBridge`.
- `cron.ts`: pure 5-field parser (UTC or `CRON_TZ=<zone>`) and `resolveDueCrons` (missed slots are
  skipped, invalid expressions are isolated).
- `kv.ts`: reserved `__internal:` keys, 128-character keys, 64 KiB values and
  the parse/serialize helpers used by adapters.
- `script.ts`: env/RPC surface, `DEVICES` depth, blocked methods and
  `loadEntrypoint`.
- `console.ts`: the single AsyncLocalStorage console-capture layer.

## Test adapters

`@devicesdk/core/engine/testing` exports `MemoryStorage`, `MemorySink`,
`FakeClock` and `MemoryKv`. They are for the harness, the CLI dev worker and
adapter tests - not for production adapters.

## Internal adapter seams

The server adapter needs a few operations that user scripts must not use:
`gateCommand`, `isConnectionAlive`, `setCapabilities`,
`sendCommandAndWaitRaw`, `rejectPendingCommands` and the `error` field on the
sink. These are marked `@internal` in the types and are deliberately still
emitted: enabling TypeScript `stripInternal` would remove them from the
published `.d.ts` while the private server still imports them, breaking its
build. The engine subpath is not documented as a user-script API; scripts
should keep using `@devicesdk/core` and `@devicesdk/core/harness`.

## Bundle

The engine is part of the published `@devicesdk/core` package (AGPL-3.0-only,
no runtime dependencies). Tree-shaking applies to consumers that only import
types; the harness and CLI import the engine at runtime.
