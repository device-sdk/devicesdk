---
title: "Error: invalid_cli_token"
description: The login of the CLI (a token that starts with dsdk_) expired, was revoked or was replaced (HTTP 401).
sidebar:
  label: invalid_cli_token
  order: 999
---

## What it means

The server does not accept the login that the CLI saved. A login lasts 30 days
and the CLI renews it while you use it.

**Retry:** no. Log in again.

## How to fix it

```bash
devicesdk login
```

Then check it with `devicesdk whoami`. If the CLI does not find your server, add
`--host https://<server>:8080`.

## Common causes

- You did not use the CLI for 30 days.
- The login was revoked in the dashboard.
- You copied `~/.devicesdk/credentials.json` to another computer. When one of
  them renews the login, the other stops working. Run `devicesdk login` on each
  computer.
- `DEVICESDK_TOKEN` has an old CLI token. Use an API token there.

## Related

- [`invalid_token`](/errors/invalid_token/) - the same for API tokens and dashboard logins.
- [`devicesdk login`](/cli/login/)
