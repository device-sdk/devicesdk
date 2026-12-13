---
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

`devicesdk dev` now runs device scripts on the server's shared engine in a
worker thread, replacing the workerd runtime; the simulation UI is served
from a local HTTP/WebSocket server.
Crons, KV, DEVICES RPC, console/log/state capture and command validation now
match `devicesdk test`/`simulate`. A synchronous loop is killed and restarted
by the worker watchdog; async throws are contained. `.dev.vars` still feeds `VARS`, and `fetch` uses Node's
global fetch. There is no per-device memory isolation and KV is in-memory
(reset on reload), documented in the dev guide.

A blocked script is detected by a worker heartbeat (default 10 s, `--block-timeout`/`DEVICESDK_DEV_BLOCK_TIMEOUT_MS`); the worker is killed and restarted. The dev server binds loopback only and validates Host/Origin.

`dev_started` now reports `http://127.0.0.1:<port>` (loopback-only bind) instead of `localhost`/all interfaces; requests with a foreign Host/Origin are rejected.

`@devicesdk/cli` no longer depends on `workerd` or ships the legacy simulator files; a clean CLI-only install drops from ~593 MB to ~476 MB on this repo (the platform binary is no longer downloaded). The remaining `workerd` entries in the monorepo lockfile come only from the optional `wrangler` devDependency used to deploy the docs/website.
