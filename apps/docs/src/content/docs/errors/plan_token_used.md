---
title: "Error: plan_token_used"
description: This MCP plan_token was already used; each token runs one action once.
sidebar:
  label: plan_token_used
  order: 999
---

## What it means

A `plan_token` works once, and an earlier call used this one. This call executed
nothing.

**Retry:** no. First check if the earlier call did what you wanted.

## How to fix it

1. Check the result, for example with `devicesdk_device_status` or
   `devicesdk_list_versions`.
2. If the action did not happen, or you want to do it again, ask for a new plan,
   show it to the user and confirm with the new token.

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
