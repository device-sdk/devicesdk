---
"@devicesdk/core": minor
"@devicesdk/server": minor
---

Run the server device runtime on the shared engine: DeviceSession keeps the WebSocket handshake, watchers, SQLite persistence, state/last_error/usage and crash isolation; script loading, FIFO dispatch, crons, RPC depth and command semantics come from `@devicesdk/core/engine`.

Inter-device RPC now enforces `MAX_CALL_DEPTH=3` for real: a cycle (A -> B -> A) or a chain deeper than 3 hops fails with "Inter-device RPC call depth limit (3) exceeded" instead of recursing indefinitely. This is a behaviour change for scripts that relied on the old unbounded path.

The private `@devicesdk/device-engine` wrapper is removed; the server imports `@devicesdk/core/engine` directly. Server-adapter seams on the engine (`gateCommand`, `isConnectionAlive`, `setCapabilities`, `sendCommandAndWaitRaw`, `rejectPendingCommands`, sink `error`) are marked `@internal` and are not part of the user-facing script API.

A device script whose `onDeviceConnect` never resolves no longer hangs the server: handshakes and engine-ready waits are bounded at 5 seconds. REST/MCP commands and the deploy reboot then use the direct socket path while the handler is still pending; lifecycle hooks for that device remain queued in its FIFO until the handler settles.

While a `onDeviceConnect` is pending, crons stay unarmed until a new deploy or reconnect completes the connect; a second handshake is collapsed while a connect is already in flight.
