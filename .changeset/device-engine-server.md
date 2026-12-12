---
"@devicesdk/server": patch
---

Run the device runtime on the shared engine: DeviceSession keeps the WebSocket handshake, watchers, SQLite persistence and crash isolation; script loading, FIFO dispatch, crons, RPC depth and command semantics now come from `@devicesdk/core/engine`. Fixes inter-device RPC cycles so they stop at the depth limit instead of recursing.
