---
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

Document that `devicesdk test` and MCP `devicesdk_simulate` run on the shared device engine (same command, cron, KV, console and RPC semantics as the server), while `devicesdk dev` keeps the legacy workerd simulator until F4. Add a CLI isolated-runner test that exercises engine command validation, fire-and-forget commands, `persistLog` and `emitState`.
