---
"@devicesdk/core": minor
"@devicesdk/server": minor
---

Run the server device runtime on the shared engine: DeviceSession keeps the WebSocket handshake, watchers, SQLite persistence, state/last_error/usage and crash isolation; script loading, FIFO dispatch, crons, RPC depth and command semantics come from `@devicesdk/core/engine`.

Inter-device RPC now enforces `MAX_CALL_DEPTH=3` for real: a cycle (A -> B -> A) or a chain deeper than 3 hops fails with "Inter-device RPC call depth limit (3) exceeded" instead of recursing indefinitely. This is a behaviour change for scripts that relied on the old unbounded path.

The private `@devicesdk/device-engine` wrapper is removed; the server imports `@devicesdk/core/engine` directly. Server-adapter seams on the engine (`gateCommand`, `isConnectionAlive`, `setCapabilities`, `sendCommandAndWaitRaw`, `rejectPendingCommands`, sink `error`) are marked `@internal` and are not part of the user-facing script API.
