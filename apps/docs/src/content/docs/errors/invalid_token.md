---
title: "Error: invalid_token"
description: The token on the request does not match any active session, API token, or legacy token.
sidebar:
  label: invalid_token
  order: 999
---


## What it means

The API recognised that the request had a token, but couldn't find a matching account in any of:

- Active dashboard sessions in the `user_sessions` table.
- Hashed API or OAuth tokens in the `tokens` table.
- Hashed CLI tokens in the `cli_tokens` table.

Since the token-scopes migration, every token issued before scopes existed was
deleted, so reusing an old raw value lands here. Create a new token (or run
`devicesdk login`) instead of retrying the old one. See
[Authentication and token scopes](/concepts/auth/).

This is distinct from [`invalid_cli_token`](../invalid_cli_token/), which fires for CLI tokens specifically (those start with `dsdk_`).

## Common causes and fixes

- **The dashboard session expired.** Sign in again on your server's dashboard at `https://<server>:8080/`.
- **The API token was revoked from the dashboard's *Tokens* page.** Generate a new one and update wherever it's stored.
- **You copied the token with leading/trailing whitespace.** Verify the header value is exactly the token, no quotes, no newlines.
- **You're using a token issued against a different server.** Tokens are scoped to the server that issued them - a token from one DeviceSDK install won't authenticate against another. Re-authenticate with `devicesdk login --host https://<server>:8080`.

## Related

- [`missing_credentials`](../missing_credentials/) - no token at all on the request.
- [`invalid_cli_token`](../invalid_cli_token/) - the CLI-specific variant of this error.
