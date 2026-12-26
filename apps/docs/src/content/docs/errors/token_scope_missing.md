---
title: "Error: token_scope_missing"
description: The token exists but has no scopes, because it was made before DeviceSDK had scopes (HTTP 401).
sidebar:
  label: token_scope_missing
  order: 999
---

## What it means

The server knows this token, but it has no list of what it may do. This happens
with tokens from an old database, for example after you restored an old backup.
The server refuses it instead of guessing.

**Retry:** no. You need a new token.

## How to fix it

- **API token:** create a new one on the **API Tokens** page of the dashboard.
- **CLI:** run `devicesdk login`.
- **MCP with browser login:** connect again.

## Related

- [`insufficient_scope`](/errors/insufficient_scope/) - the token has scopes, but not the one you need.
- [Authentication and token scopes](/concepts/auth/)
