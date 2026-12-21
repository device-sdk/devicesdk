---
"@devicesdk/server": minor
"@devicesdk/docs": minor
"@devicesdk/cli": patch
---

MCP: bind `confirm` execution to the `dry_run` plan (plans/025).

- Plans now return an opaque single-use `plan_token` (5 minute expiry) bound
  to the authenticated user and credential, the tool name, a canonical hash of
  the action arguments, and a hash of the relevant state preconditions read at
  planning time (device snapshot, version entries, project/device content, and
  compact OTA/backup state: only fields that can change the action, not live
  progress or unrelated growing lists).
- A gated `confirm: true` now requires that `plan_token`; the token is consumed
  atomically before the REST call (local upload/batch validation runs first).
  Replays, parallel confirms, expired tokens, tokens from another
  user/credential/tool, changed arguments and changed state are refused with
  structured `plan_token_required`, `plan_token_invalid`,
  `plan_token_expired`, `plan_token_used`, `plan_mismatch` and
  `plan_state_changed` errors.
- **Behaviour change:** clients that previously called a gated `confirm: true`
  directly (disruptive command, deploy, delete, rotation, backup/OTA admin
  action, or upload/deploy while the device is connected/unknown) now receive
  `plan_token_required`. Call `dry_run: true` first, show the plan, then repeat
  the same arguments with `confirm: true` and the returned `plan_token`.
  Non-disruptive `send_command` and known-offline upload/deploy with
  `confirm: true` keep their previous behaviour and need no token. The REST API
  is unchanged.
- Docs (`mcp.md`), error pages, MCP instructions, prompts, output schemas and
  `devicesdk init`'s generated `AGENTS.md` describe the plan-token flow.
