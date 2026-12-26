---
title: "Error: invalid_token"
description: The API token, OAuth token or dashboard login is unknown, expired or revoked (HTTP 401). MCP tools call it token_invalid.
sidebar:
  label: invalid_token
  order: 999
---

## What it means

The request had a token, but the server does not know it. The MCP tools report
the same problem as `token_invalid`.

**Retry:** no. You need a new token.

## How to fix it

- **API token:** create a new one on the **API Tokens** page of the dashboard and
  replace the old one.
- **Dashboard:** sign in again.
- **MCP with browser login:** connect again. That token lasts 30 days.
- **Device:** its token was replaced. Flash it again with
  `devicesdk flash <device>`.

## Common causes

- The token was revoked or expired.
- The token is from another DeviceSDK server.
- The header has quotes, spaces or a line break around the token. It must be
  exactly `Authorization: Bearer <token>`. To test it:

  ```bash
  curl https://devicesdk.local:8080/v1/user/me \
    --cacert ca.pem \
    -H "Authorization: Bearer $DEVICESDK_API_TOKEN"
  ```

## Related

- [`missing_credentials`](/errors/missing_credentials/) - no token at all.
- [`invalid_cli_token`](/errors/invalid_cli_token/) - the login of the CLI.
