---
"@devicesdk/server": minor
"@devicesdk/docs": minor
"@devicesdk/cli": patch
---

MCP: bind `confirm` execution to the `dry_run` plan (plans/025).

- Plans now return an opaque single-use `plan_token` (5 minute expiry) bound
  to the authenticated user and credential, the tool name, a canonical hash of
  the action arguments, and a hash of the state preconditions read at planning
  time (device snapshot/version list/project/device/OTA releases/backups).
- `confirm: true` now requires that `plan_token`; the token is consumed
  atomically before the REST call. Replays, parallel confirms, expired tokens,
  tokens from another user/credential/tool, changed arguments and changed
  state are refused with structured `plan_token_required`,
  `plan_token_invalid`, `plan_token_expired`, `plan_token_used`,
  `plan_mismatch` and `plan_state_changed` errors.
- **Behaviour change:** clients that previously called `confirm: true` without
  a preceding plan now receive `plan_token_required`. Call `dry_run: true`
  first, show the plan, then repeat the same arguments with `confirm: true`
  and the returned `plan_token`. Offline uploads/deploys without `confirm` and
  non-disruptive `send_command` calls keep executing directly. The REST API is
  unchanged.
- Docs (`mcp.md`), error pages, MCP instructions, prompts, output schemas and
  `devicesdk init`'s generated `AGENTS.md` describe the plan-token flow.
