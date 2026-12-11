---
"@devicesdk/server": minor
"@devicesdk/docs": minor
---

MCP: action control for agents (plans/016 F2.3).

- Per-credential MCP rate limits with fixed one-minute windows: one bucket per
  tool class (`read` 120/min, `write` 30/min, `hardware` 20/min) plus one for
  every `/mcp` request (240/min), configurable with `MCP_RATE_LIMIT_*_PER_MIN`
  (0 disables a bucket). Over budget returns `rate_limited` (retryable, with
  `details.retry_after_seconds`) or HTTP 429 with `Retry-After`.
- `devicesdk_send_command` classifies every command (`read`, `actuate`,
  `disrupt`); disruptive commands (`reboot`, `watchdog_configure`) require
  `confirm: true` and otherwise return a plan. `dry_run: true` validates
  connectivity/capabilities and returns the effects without touching the
  device.
- `devicesdk_upload_script` and `devicesdk_deploy_version` return a plan and
  require `confirm: true` when the device is connected (they restart it);
  `dry_run` validates the script (syntax, entrypoint, size) or the target
  version without storing or deploying anything.
- Scopes are now also checked inside the tool layer, so plans cannot bypass the
  scope the REST route would enforce.
- The REST `/command` route keeps its scope check and no confirm flag (audited
  in F2.3): confirm is an agent UX guard, the scope is the control.
