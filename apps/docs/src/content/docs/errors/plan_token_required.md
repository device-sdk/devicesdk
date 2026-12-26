---
title: "Error: plan_token_required"
description: "An MCP tool that needs a confirmation got confirm: true without the plan_token of a plan."
sidebar:
  label: plan_token_required
  order: 999
---

## What it means

This action needs an approved plan, and `confirm: true` alone is not enough.
Nothing was executed.

**Retry:** no, not without a token.

## How to fix it

1. Make the call without `confirm` (or with `dry_run: true`). For example,
   `devicesdk_send_command`:

   ```json
   { "projectId": "home", "deviceId": "lamp", "type": "reboot" }
   ```

2. Show the returned plan to the user and wait for a yes.
3. Repeat the call with the same arguments and the token from the plan:

   ```json
   {
     "projectId": "home",
     "deviceId": "lamp",
     "type": "reboot",
     "confirm": true,
     "plan_token": "<token from the plan>"
   }
   ```

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
