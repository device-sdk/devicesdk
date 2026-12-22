# 025 - Bind MCP confirm to the approved dry_run plan

## Problem

Before this change, the MCP write tools treated `confirm: true` as a boolean
UX guard only. No plan token, hash, expiry, user/credential binding, single-use
record or state precondition existed. Consequences:

- `dry_run` returned a plan, but `confirm: true` accepted different arguments
  (different payload, script, entrypoint, version or note).
- State could change between plan and confirm (another deploy, upload, rename,
  reconnect or token rotation by another session or the CLI) and the confirm
  silently executed against the new state.
- Any credential with the tool scope could confirm another session's plan, and
  the same `confirm` could be replayed or sent twice in parallel.
- Plans did not expire.

`confirm` remains a UX guard rather than a security control (the token scope is
still enforced by the REST route); the unit's goal is that the operation run
after `confirm` is exactly the operation approved in the plan.

## Design

Server-stored opaque tokens in `mcp_plan_tokens` (migration 0044):

- `PlanTokenStore.issue()` (apps/server/src/mcp/planTokens.ts) mints a random
  32-byte base64url token and stores only its HMAC-SHA-256 hash (`hashToken`
  with `apiTokenSecret`) together with:
  - `user_id` and `credential` (`token:<id>` or `user:<id>` from `identity`);
  - `tool` name;
  - `args_hash` = SHA-256 of canonical JSON (sorted keys) of the tool's
    normalized action arguments, excluding `dry_run`, `confirm`, `plan_token`;
  - `state_hash` = SHA-256 of canonical JSON of the plan's state preconditions;
  - `created_at`, `expires_at` (5 minutes), `used_at` NULL.
- Dry-run and missing-confirm plans return `result.plan_token`, and
  `how_to_confirm` tells the agent to pass it with `confirm: true`.
- `confirm: true` requires `plan_token` wherever `confirm` is an actual gate
  (actions with a disruptive or irreversible effect). Consumption is one
  conditional `UPDATE ... SET used_at = now WHERE token_hash = ... AND used_at
  IS NULL AND expires_at > now AND user_id = ... AND credential = ... AND tool =
  ... AND args_hash = ... AND state_hash = ...`. Exactly one of two parallel
  confirms changes the row; a replay loses. Failures are diagnosed without
  consuming:
  - `plan_token_required` (missing);
  - `plan_token_invalid` (unknown/tampered, or wrong user/credential);
  - `plan_token_expired`;
  - `plan_token_used`;
  - `plan_mismatch` (tool or arguments differ);
  - `plan_state_changed` (preconditions differ).
- The token is consumed before the REST call. If the REST call itself fails the
  plan is spent and the agent must plan again.

### When `plan_token` is required

The token binds every `confirm: true` that actually gates a disruptive or
irreversible action, exactly the places where `confirm` was already required:

| Tool | `confirm: true` gate | Token required with `confirm: true`? |
| --- | --- | --- |
| `devicesdk_send_command` | disruptive commands (`reboot`, `watchdog_configure`) | yes for disruptive; non-disruptive (`read`/`actuate`) commands execute directly and ignore `confirm`, so no token is required (or checked) |
| `devicesdk_upload_script`, `devicesdk_deploy_version` | device connected or connectivity unknown (may restart) | yes when connected/unknown; on a device known to be offline nothing restarts, so `confirm` is ignored and no token is required |
| `devicesdk_deploy_batch` | always (creates a version per device and restarts connected ones; offline devices pick it up later) | yes |
| `devicesdk_update_project` / `devicesdk_update_device` (`action: delete`) | always (destructive) | yes |
| `devicesdk_device_token_rotate` | always (revokes token, drops live device) | yes |
| `devicesdk_backup_create` | always (writes a secret-bearing archive on the server) | yes |
| `devicesdk_ota_sign` | always (signs and stores an OTA manifest) | yes |
| `devicesdk_device_ota` | always (sends an OTA offer, device downloads and reboots) | yes |

`dry_run: true` still returns a plan with a (then unused) `plan_token` on every
plan-capable tool. When the gate does not apply (non-disruptive
`send_command`; offline `upload_script`/`deploy_version` with `confirm: true`),
the call executes as before without requiring a token.

### State preconditions per tool

State is hashed from the fields that determine whether or how the confirmed
action can run, not from naturally growing lists or live progress:

| Tool | State hashed at plan and re-read at confirm |
| --- | --- |
| `devicesdk_send_command` | device snapshot: connected, firmware, protocol, capabilities, current version; lookup reason (disruptive commands only) |
| `devicesdk_upload_script` | same device snapshot (current version changes on upload/deploy) |
| `devicesdk_deploy_version` | device snapshot plus the existing version entries (`version_id`, `is_current`) |
| `devicesdk_deploy_batch` | snapshot of every target device (existence, connectivity, current version) |
| `devicesdk_update_project` (delete) | existence probe result/status and project content (devices included) |
| `devicesdk_update_device` (delete) | device snapshot and lookup |
| `devicesdk_device_token_rotate` | device snapshot and lookup |
| `devicesdk_backup_create` | constant `{ operation: "backup_create" }`: creating a new archive does not depend on the existing backup list. A newly appearing archive does not invalidate a create plan (concurrent runs are refused by the route with `backup_in_progress`). A future restore/delete tool would bind to that archive's `id`/`sha256` instead |
| `devicesdk_ota_sign` | compact release state for the requested `target`/`build`: the existing manifest for that exact target+build (immutable identity fields: id, target, build, min_build, key_id, sha256, size) and the highest signed build for the same target (the downgrade/+1000-jump ceiling). New releases for other targets or other builds do not change the hash |
| `devicesdk_device_ota` | device snapshot and lookup plus the latest OTA attempt's identity (`id`, `target`, `build`) and terminal state. Active statuses (`offered`, `downloading`, `verifying`) are collapsed to `in_progress`, excluding `bytes_served`, `requests` and `updated_at`, so download progress does not invalidate the plan; a new attempt id or terminal transition does |

Local, side-effect-free validation runs before consumption where it exists:
`upload_script` (size, syntax, entrypoint export) and `deploy_batch` (device
cap, aggregate and per-script size, syntax, entrypoint export) validate before
`requirePlanToken`, so an invalid request does not burn the token. After that
the token is consumed before the REST call; a failure in the REST route still
burns it and requires a fresh `dry_run`.

### Notices for ignored controls

When an executed call sends `confirm: true` where confirmation is not a gate
(non-disruptive `send_command`; `upload_script`/`deploy_version` on a device
known to be offline), or sends a `plan_token` that is ignored, the success
result carries an optional additive `notices` array inside `result`:
`{ code: "confirm_ignored", message }` and/or
`{ code: "plan_token_ignored", message }`. A supplied `plan_token` on this path
is neither checked nor consumed. The field is absent on normal calls, plans,
gated executions and errors, and the token value is never included in the
response. The output contracts
for those three tools declare `notices` optionally, and the legacy tools/list
snapshot changes only for those output schemas.

### Behaviour change

Every `confirm: true` execution where `confirm` is a gate (table above) now
requires the `plan_token` returned by its `dry_run`/plan call. Clients that
previously called those with `confirm: true` directly receive
`plan_token_required` and must plan first. Calls where `confirm` is not a gate
(non-disruptive `send_command`, offline `upload_script`/`deploy_version`)
keep their previous behaviour: `confirm: true` without a token still executes
and ignores/does not consume any supplied token. This is documented in the
changeset, `docs/mcp.md`, the server instructions, generated `AGENTS.md`,
prompts and the new error-code pages.

### Tests

`apps/server/tests/e2e/mcp-plan-binding.test.ts` (plus existing action tests
updated to the plan flow) covers: confirm with different arguments; own
`constructor` payload key mismatch (and unit coverage for `__proto__` keys in
canonical hashing/`plan_mismatch`); state changed between plan and confirm
(another deploy/upload/update); expired token; token from another user,
another credential and another tool/project; replay; two parallel confirms
where exactly one executes; and no-token confirm succeeding where it is not a
gate. `tests/unit/plan-tokens.test.ts` covers canonical JSON preserving all
own keys (`__proto__`, `constructor`), different hashes, the helper's
`plan_mismatch` mapping, and compact OTA attempt/release state hashes.
`tests/e2e/mcp-plan-binding.test.ts` also asserts the additive `notices`
(`confirm_ignored`, `plan_token_ignored`) on ignored-control executions, the
new `plan_token_ignored` message, that the `plan_token` value is never echoed,
and that `notices` is absent on normal executions, dry_run plans, gated
executions and errors (`device_offline`) even with those controls; a real plan
token ignored by a non-gate call remains consumable by its gated confirm.
