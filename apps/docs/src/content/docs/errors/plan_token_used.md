---
title: "Error: plan_token_used"
description: The MCP plan_token was already consumed.
sidebar:
  label: plan_token_used
  order: 999
---

## What it means

Plan tokens are single-use. The token was already claimed by an earlier
`confirm: true` call (including a replayed request or the winning call of two
parallel confirms); nothing was executed by this call. Consumption is atomic:
two simultaneous confirms cannot both run.

## How to fix it

- If the earlier confirm succeeded, verify the result/device state instead of
  repeating the action.
- If you intend to execute the operation again, plan again with
  `dry_run: true`, show the new plan to the user and confirm with the new
  `plan_token`.
- Do not replay a token in a retry loop.

## Related

- [`plan_token_required`](../plan_token_required/)
- [`plan_token_invalid`](../plan_token_invalid/)
- [`plan_token_expired`](../plan_token_expired/)
