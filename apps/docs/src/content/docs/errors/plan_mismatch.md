---
title: "Error: plan_mismatch"
description: The confirmed tool or arguments differ from the approved MCP plan.
sidebar:
  label: plan_mismatch
  order: 999
---

## What it means

The `plan_token` is valid for this caller and unused, but the `confirm: true`
call does not match the plan: either it is a different tool or the action
arguments (payload, script, entrypoint, version, target device, note, ...)
differ from those hashed into the token at `dry_run`/plan time. Only
`dry_run`, `confirm` and `plan_token` may differ between plan and confirm.

## How to fix it

- Repeat the confirm call with exactly the arguments shown in the plan.
- If the arguments genuinely changed, run `dry_run: true` with the new
  arguments, show the new plan to the user and confirm with its new
  `plan_token`.
- Nothing was executed by the mismatched call.

## Related

- [`plan_state_changed`](../plan_state_changed/)
- [`plan_token_invalid`](../plan_token_invalid/)
- [`plan_token_used`](../plan_token_used/)
