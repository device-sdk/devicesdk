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
- Execution policy (`SIMULATE_SANDBOX`, `SIMULATE_INLINE`): `auto` (default)
  allows inline scripts only when bubblewrap passes a startup self-test, and
  then runs them under `--unshare-all` (pid/net/ipc/uts/mount), `--die-with-parent`,
  a cleared environment, a size-capped `/tmp` tmpfs and read-only mounts of only
  the bun binary, system libraries and the generated harness bundle; there is no
  `/proc` of the server, no `DATA_DIR`/home/`/srv` and no network. The startup
  self-test checks those isolation properties, not just startup. Without a
  usable sandbox (the normal case in Docker), inline is disabled and only the
  deployed script runs with full OS-user access, as in production. There is no
  seccomp filter. `off` disables the tool; `unsafe` is an explicit opt-in
  to run inline code without a sandbox. `SIMULATE_INLINE=false` keeps
  deployed-only mode.
- Every mode uses a separate Bun child process as a session leader: hard
  timeout (default 5 s, max 15 s), process-group/descendant kill, a cgroup
  with MemoryMax/MemorySwapMax=0/TasksMax=64 when a user systemd is available
  (RLIMIT_AS and a per-run `ulimit -u` = current uid tasks + 128 otherwise,
  with a logged warning), CPU/file/socket limits, a per-run 0700 HOME/TMPDIR
  removed afterwards, minimal environment, capped output and throwing stubs for
  `fetch`/`WebSocket`/`XMLHttpRequest`/`EventSource`/`Bun.spawn`.
- Child reports are validated with zod and copied field by field; identity and
  trust fields are set after the child result. stderr is path-redacted. One
  simulation per credential and two per server; `simulation_disabled` and
  `simulation_inline_disabled` errors explain the three modes.
- Two simulations run concurrently; further calls return `rate_limited`.
  New error codes `simulation_timeout` and `simulation_failed` are documented.
- `@devicesdk/core/harness` exports `executeHarnessStep`, shared by the CLI
  `devicesdk test` runner and the server tool. `init` AGENTS.md, MCP
  instructions and the `deploy-script` prompt now point at simulate, and the
  harness records the timestamp on every command.
