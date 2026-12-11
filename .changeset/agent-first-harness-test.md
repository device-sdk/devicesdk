---
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Add a headless device-script harness and `devicesdk test`, plus a typecheck
gate on `build`/`deploy`.

- `@devicesdk/core/harness` loads a `devicesdk build` bundle (or a class) with
  fake `DEVICE`/`DEVICES`/`VARS`, in-memory KV with the `__internal:` rule,
  programmable command responses and capability gating, emitted-state capture,
  console capture with levels, a controllable UTC cron clock, and a shared RPC
  registry with the server's depth limit. Works in both Bun and Node.
- `devicesdk test [device]` runs a smoke pass (connect + each cron once) or a
  `tests/<device>.scenario.ts|json` scenario, with the standard `--json`
  envelope and a new stable exit code `7` (`test_failed`).
- `build`, `deploy` and `test` typecheck the project with the project's own
  `typescript` before bundling/uploading. Errors include
  `file:line:column TSxxxx`, are exposed as `error.details.diagnostics` in JSON
  mode, and fail before any upload. `--skip-typecheck` opts out when the
  project has no TypeScript toolchain.
- `init` now generates a `typecheck`/`test` script, a DOM-enabled tsconfig, an
  example scenario, and an updated `AGENTS.md`.
