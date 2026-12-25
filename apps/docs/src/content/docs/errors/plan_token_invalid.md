---
title: "Error: plan_token_invalid"
description: The MCP plan_token is unknown, tampered, or was issued to another user, credential or tool.
sidebar:
  label: plan_token_invalid
  order: 999
---

## What it means

The `plan_token` sent with `confirm: true` does not match a stored plan for the
current caller. Tokens are opaque, HMAC-hashed server-side and bound to the
authenticated user, the credential (API/OAuth token or session), the tool name,
the canonical arguments and the state snapshot seen at plan time. A token from
a different user, a second API token of the same user, or a different tool is
refused.

## How to fix it

- Re-run `dry_run: true` (or the plan call) with the **same credential** you
  will use to confirm, and pass the fresh `plan_token` it returns.
- Do not edit or truncate the token; copy it verbatim from the plan result.
- Confirm the tool name matches the plan's `plan.tool` field.

## Related

- [`plan_token_required`](../plan_token_required/)
- [`plan_mismatch`](../plan_mismatch/)
- [`plan_state_changed`](../plan_state_changed/)
- [`plan_token_expired`](../plan_token_expired/)
- [`plan_token_used`](../plan_token_used/)
