---
title: "Error: plan_token_expired"
description: The MCP plan_token is older than 5 minutes.
sidebar:
  label: plan_token_expired
  order: 999
---

## What it means

Plan tokens have a short lifetime (5 minutes from issuance) so a stale approval
cannot execute later against a device that has moved on. The token was found
and belonged to this caller, but its expiry passed before `confirm: true`.

## How to fix it

- Run `dry_run: true` (or the plan call) again.
- Show the fresh plan to the user and confirm promptly with the new
  `plan_token`.
- Consider splitting long reviews from execution: plan when the user is ready
  to approve.

## Related

- [`plan_token_required`](../plan_token_required/)
- [`plan_token_invalid`](../plan_token_invalid/)
- [`plan_token_used`](../plan_token_used/)
