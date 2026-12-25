---
title: "Error: token_scope_missing"
description: The token has no recorded scopes and is rejected instead of defaulting to admin.
sidebar:
  label: token_scope_missing
  order: 999
---

## What it means

The token matched an active row, but that row has no scope set. DeviceSDK never
guesses a default for such a row - it is rejected with `401`:

```json
{
  "success": false,
  "error": "Token has no scopes. Tokens issued before the scopes upgrade were invalidated.",
  "code": "token_scope_missing",
  "hint": "Create a new API token on the dashboard's Tokens page (choose its scopes), or run `devicesdk login` for a CLI token. OAuth clients must restart the authorization flow.",
  "docs": "https://docs.devicesdk.com/errors/token_scope_missing/"
}
```

## Common causes and fixes

- **The token predates token scopes.** The scopes migration deletes every old
  API, CLI and OAuth token, so a live old token normally returns
  [`invalid_token`](../invalid_token/) instead. If a row survived (for example a
  token inserted directly into SQLite), it still has no scopes.
- **A custom integration writes `tokens` rows itself.** Always set `scope`
  explicitly, for example `"read,write"` or `"admin"`, when inserting a token
  row. Do not rely on a default.
- **Restoring an old database backup.** Token rows restored from before the
  scopes migration have no scope column and are rejected; users re-authenticate.

## How to fix it

Create a new API token on the dashboard's **Tokens** page, run
`devicesdk login` for the CLI, or restart the OAuth flow for MCP clients. There
is no migration that promotes an old token.

## Related

- [Authentication and token scopes](/concepts/auth/)
- [`insufficient_scope`](../insufficient_scope/) - the token is valid but needs a broader scope.
- [`invalid_token`](../invalid_token/) - no matching token at all.
