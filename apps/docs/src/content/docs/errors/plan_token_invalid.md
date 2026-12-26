---
title: "Error: plan_token_invalid"
description: The MCP server does not know this plan_token, or it belongs to another credential.
sidebar:
  label: plan_token_invalid
  order: 999
---

## What it means

The server has no plan with this token for you. The token was changed or cut, or
the plan was made with another API token or login. Nothing was executed.

**Retry:** no, not with this token. Ask for a new plan.

## How to fix it

1. Make the call again without `confirm` (or with `dry_run: true`), with the same
   credential that will confirm.
2. Show the plan to the user.
3. Copy the new `plan_token` exactly and confirm.

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
