---
"@devicesdk/server": minor
"@devicesdk/core": patch
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

Add `devicesdk_simulate`: run a device script with no hardware, network or
database, and see what it would do.

- New MCP tool `devicesdk_simulate` (`write` scope, because it executes code)
  simulates the deployed script or a new bundle against ordered
  `connect`/`disconnect`/`message`/`tick`/`call` steps, with optional `vars`,
  programmable `commandResponses`, `capabilities` and `timeoutMs`. It returns
  the logs, commands the script would send, emitted state, final KV, per-step
  errors and duration; every script-produced field is marked
  `content_trust: "untrusted"`.
- Execution is isolated: a separate Bun child process with a hard timeout
  (default 5 s, max 15 s), a 768 MiB address-space limit on Linux, capped
  output, a minimal environment (no server secrets) and throwing stubs for
  `fetch`/`WebSocket`/`XMLHttpRequest`/`EventSource`. This protects server
  availability; it is not a security sandbox.
- Two simulations run concurrently; further calls return `rate_limited`.
  New error codes `simulation_timeout` and `simulation_failed` are documented.
- `@devicesdk/core/harness` exports `executeHarnessStep`, shared by the CLI
  `devicesdk test` runner and the server tool. `init` AGENTS.md, MCP
  instructions and the `deploy-script` prompt now point at simulate, and the
  harness records the timestamp on every command.
