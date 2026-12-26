---
title: "Error: plan_state_changed"
description: The project or device changed between the MCP plan and its confirmation, so the action did not run.
sidebar:
  label: plan_state_changed
  order: 999
---

## What it means

The plan is no longer true. After it was made, the device connected or
disconnected, someone deployed another version, or the project or device was
changed. Nothing was executed.

**Retry:** no, not with this token. Ask for a new plan.

## How to fix it

1. Make the call again without `confirm` (or with `dry_run: true`).
2. Show the new plan to the user: the effect can be different now.
3. Confirm with the new `plan_token`.

If it happens each time, the device keeps losing its connection. Check it with
`devicesdk_diagnostics`.

## Related

- [How plans and confirmations work](/mcp/#confirm-an-action-dry_run-confirm-and-plan_token)
