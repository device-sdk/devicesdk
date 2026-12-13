---
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

`devicesdk dev` now runs device scripts on the server's shared engine in a
worker thread and serves the simulation UI from a local HTTP/WebSocket server.
Crons, KV, DEVICES RPC, console/log/state capture and command validation now
match `devicesdk test`/`simulate`. A synchronous loop is killed and restarted
by the worker watchdog; async throws are contained. There is no per-device
memory isolation and KV is in-memory (reset on reload), documented in the dev
guide.
