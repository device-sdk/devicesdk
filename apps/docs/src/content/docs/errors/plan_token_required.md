---
title: "Error: plan_token_required"
description: "MCP confirm: true was sent without the plan_token from a plan."
sidebar:
  label: plan_token_required
  order: 999
---

## What it means

An MCP mutating tool was called with a gated `confirm: true`, but the
`plan_token` from its plan was missing. Every `confirm: true` that gates a
disruptive or irreversible action (disruptive commands, deletes, token
rotation, backup/OTA admin actions, batch deploys, and upload/deploy on a
connected or unknown device) must be bound to the plan the user approved.
Non-disruptive commands and known-offline upload/deploy are not gated: they
ignore `confirm` and never return this error.

## How to fix it

1. Call the same tool with `dry_run: true` (or without `confirm` to receive a
   plan) and show the returned plan to the user.
2. Repeat the call with the same arguments, `confirm: true` and the
   `plan_token` field from that plan.
3. Do not retry `confirm: true` without a token: nothing was executed.

## Related

- [`plan_token_invalid`](../plan_token_invalid/) - unknown or foreign token
- [`plan_token_expired`](../plan_token_expired/) - older than 5 minutes
- [`plan_token_used`](../plan_token_used/) - already consumed
- [`plan_mismatch`](../plan_mismatch/) - arguments differ from the plan
- [`plan_state_changed`](../plan_state_changed/) - target changed after planning

```json
{
  "success": false,
  "error": {
    "code": "plan_token_required",
    "message": "confirm: true requires the plan_token returned by dry_run ...",
    "hint": "...",
    "docs": "https://docs.devicesdk.com/errors/plan_token_required/",
    "retryable": false,
    "details": { "tool": "devicesdk_send_command", "reason": "missing" }
  }
}
```
