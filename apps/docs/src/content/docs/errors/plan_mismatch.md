---
title: "Error: plan_mismatch"
description: "The MCP call with confirm: true has other arguments, or another tool, than the plan that was approved."
sidebar:
  label: plan_mismatch
  order: 999
---

## What it means

A `plan_token` is valid only for the exact call that was planned. This call has
another tool or other arguments. Nothing was executed.

**Retry:** yes, with exactly the arguments of the plan. This error does not use up
the token.

## How to fix it

- Repeat the call with the arguments of the plan. Only `dry_run`, `confirm` and
  `plan_token` may be different.
- If you want the new arguments, ask for a new plan with them, show it to the user
  and confirm with its token.

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
