---
title: "Error: plan_token_expired"
description: The plan_token of an MCP plan is older than 5 minutes, so the action did not run.
sidebar:
  label: plan_token_expired
  order: 999
---

## What it means

A `plan_token` works for 5 minutes, so that an old approval cannot run later.
Nothing was executed.

**Retry:** no, not with this token. Ask for a new plan.

## How to fix it

1. Make the call again without `confirm` (or with `dry_run: true`).
2. Show the new plan to the user.
3. Confirm within 5 minutes with the new `plan_token`.

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
