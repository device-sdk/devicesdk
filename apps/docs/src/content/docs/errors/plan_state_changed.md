---
title: "Error: plan_state_changed"
description: The target state changed between the MCP plan and confirm.
sidebar:
  label: plan_state_changed
  order: 999
---

## What it means

The `plan_token` matched the caller, tool and arguments, but the state the plan
was built from is no longer current. The server compares a state snapshot taken
at plan time and again before confirming: device connectivity, firmware,
protocol/capabilities and current version, the version list for a deploy, the
project/device content for deletes, target device snapshots for batching, OTA
release/attempt lists, or the backup list. Another session, the CLI or a
background process changed that state (for example another deploy, upload,
rename or reconnect).

## How to fix it

- Run `dry_run: true` again to get a plan based on the current state.
- Show the updated plan to the user and obtain approval before confirming with
  the new `plan_token`.
- Nothing was executed by the stale confirm.

## Related

- [`conflict`](../conflict/) - the REST resource changed mid-request
- [`plan_mismatch`](../plan_mismatch/)
- [`plan_token_used`](../plan_token_used/)
