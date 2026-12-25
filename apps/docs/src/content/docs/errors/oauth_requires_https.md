---
title: "Error: oauth_requires_https"
description: OAuth and MCP discovery are disabled over plain HTTP on a non-loopback host.
sidebar:
  label: oauth_requires_https
  order: 999
---

## What it means

OAuth 2.1 and the MCP authorization spec require HTTPS for the authorization
server (only `localhost` is exempt). This server is being reached over plain
HTTP on a LAN host, so it refuses the OAuth/MCP discovery and protocol
surfaces:

```json
{
  "success": false,
  "error": "OAuth and MCP discovery require HTTPS. This server is being reached over plain HTTP.",
  "code": "oauth_requires_https",
  "hint": "Use an API token with scopes in `Authorization: Bearer <token>` (create one on the dashboard's Tokens page; read+write is the default), or serve this server over HTTPS (reverse proxy, Tailscale, or a certificate on the server).",
  "docs": "https://docs.devicesdk.com/guides/self-hosting/#mcp-over-the-lan-static-token-or-https"
}
```

Affected paths: `/.well-known/oauth-authorization-server`,
`/.well-known/oauth-protected-resource` (and its `/mcp` form),
`/oauth/register`, `/oauth/authorize`, `/oauth/token`.

Related behaviour: a `401` from `/mcp` over plain HTTP advertises only `Bearer`
(no `resource_metadata` pointer), so MCP clients do not try to discover an
authorization server that will refuse them.

## How to fix it

- **Use a static scoped API token** (the normal HTTP LAN path): create one on
  the dashboard's **Tokens** page and send it as
  `Authorization: Bearer <token>`. `devicesdk init` writes this into `.mcp.json`
  for HTTP hosts.
- **Serve the server over HTTPS**: put it behind a reverse proxy (Caddy, nginx,
  Traefik), Tailscale, or a certificate on the server, and set
  `TRUST_PROXY=true` plus `SECURE_COOKIES=true` when a proxy terminates TLS and
  sends `X-Forwarded-Proto: https`.
- **Use `localhost`** for local development - loopback is exempt from the HTTPS
  requirement.

There is no environment variable to force OAuth over insecure HTTP.

## Related

- [Authentication and token scopes](/concepts/auth/)
- [MCP](/mcp/)
- [Self-hosting guide](/guides/self-hosting/)
