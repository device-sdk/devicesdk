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
- `confirm: true` requires `plan_token`. Consumption is one conditional
  `UPDATE ... SET used_at = now WHERE token_hash = ... AND used_at IS NULL AND
  expires_at > now AND user_id = ... AND credential = ... AND tool = ... AND
  args_hash = ... AND state_hash = ...`. Exactly one of two parallel confirms
  changes the row; a replay loses. Failures are diagnosed without consuming:
  - `plan_token_required` (missing);
  - `plan_token_invalid` (unknown/tampered, or wrong user/credential);
  - `plan_token_expired`;
  - `plan_token_used`;
  - `plan_mismatch` (tool or arguments differ);
  - `plan_state_changed` (preconditions differ).
- The token is consumed before the REST call. If the REST call itself fails the
  plan is spent and the agent must plan again.

### State preconditions per tool

| Tool | State hashed at plan and re-read at confirm |
| --- | --- |
| `devicesdk_send_command` | device snapshot: connected, firmware, protocol, capabilities, current version; lookup reason |
| `devicesdk_upload_script` | same device snapshot (current version changes on upload/deploy) |
| `devicesdk_deploy_version` | device snapshot plus the version list (`version_id`, `is_current`) |
| `devicesdk_deploy_batch` | snapshot of every target device (existence, connectivity, current version) |
| `devicesdk_update_project` (delete) | existence probe result/status and project content (devices included) |
| `devicesdk_update_device` (delete) | device snapshot and lookup |
| `devicesdk_device_token_rotate` | device snapshot and lookup |
| `devicesdk_backup_create` | backup list result |
| `devicesdk_ota_sign` | OTA release list result |
| `devicesdk_device_ota` | device snapshot plus latest OTA attempt status |

Offline upload/deploy without `confirm` still execute directly (nothing
restarts); `confirm: true` always requires a token. Non-disruptive
`devicesdk_send_command` commands still execute directly without a plan.

## Behaviour change

Every `confirm: true` execution now requires the `plan_token` returned by its
`dry_run`/plan call. Clients that previously called `confirm: true` directly
receive `plan_token_required` and must plan first. This is documented in the
changeset, `docs/mcp.md`, the server instructions, generated `AGENTS.md`,
prompts and the new error-code pages.

## Tests

`apps/server/tests/e2e/mcp-plan-binding.test.ts` (plus existing action tests
updated to the plan flow) covers: confirm with different arguments; state
changed between plan and confirm (another deploy/upload/update); expired token;
token from another user, another credential and another tool/project; replay;
two parallel confirms where exactly one executes.
