---
title: "Error: oauth_requires_https"
description: OAuth login for MCP clients does not work over plain HTTP, except on localhost (HTTP 403); use HTTPS or an API token.
sidebar:
  label: oauth_requires_https
  order: 999
---

## What it means

An MCP client tried to log in through the browser, but it reached the server over
plain HTTP. The server allows this login only over HTTPS or on `localhost`.

A DeviceSDK server uses HTTPS unless you turned it off with `TLS_ENABLED=0`.

**Retry:** no, not at the same address.

## How to fix it

- **Use the HTTPS address**, for example `https://devicesdk.local:8080/mcp`, and
  [trust the certificate](/agent-setup/#trust-the-certificate) of the server.
- **Or use an API token.** It also works over plain HTTP. See
  [Use an API token](/agent-setup/#use-an-api-token).
- **Behind a reverse proxy** with HTTPS, set `TRUST_PROXY=true` so the server
  knows that the outside connection is secure.

No setting allows OAuth over plain HTTP.

## Related

- [OAuth requires HTTPS](/concepts/auth/#oauth-requires-https)
- [Self-hosting](/guides/self-hosting/)
