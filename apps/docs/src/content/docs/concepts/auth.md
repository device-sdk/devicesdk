---
title: Authentication and token scopes
description: How requests authenticate to a DeviceSDK server, and what each credential's scopes allow
sidebar:
  order: 2
---

Every request to the REST API authenticates with a bearer credential, and every
credential carries a set of **scopes**. A route declares the scope it needs;
a request without it is refused with `403 insufficient_scope` before the
handler runs.

## Credentials and their scopes

| Credential | How it is created | Scopes |
| --- | --- | --- |
| Dashboard session | Signing in to the dashboard | `admin` |
| CLI token (`devicesdk login`, starts with `dsdk_`) | Device-code flow | `admin` (it is the user's own machine) |
| API token | Dashboard **Tokens** page or `POST /v1/tokens` | Chosen by the user, default `read` + `write` |
| OAuth / MCP token | OAuth 2.1 + PKCE authorization code | The scopes the user grants on the consent screen (default `read` + `write`) |
| Device firmware token | Issued when firmware is downloaded | `hardware` only (it exists to connect that device) |

`admin` implies every other scope. It is never granted to OAuth clients: the
authorization server rejects an `admin` scope request with `invalid_scope`, and
the consent screen only offers `read`, `write` and `hardware`.

## Scope reference

| Scope | Allows |
| --- | --- |
| `read` | `GET`/`HEAD`: projects, devices, status, logs, metrics, entities, scripts and env var keys. |
| `write` | Creating/updating projects, devices, env vars and script versions, uploading and deploying scripts. |
| `hardware` | Anything that reaches the physical device: `POST .../command` (GPIO, I2C, reboot, ...) and firmware downloads (which also rotate the device token). |
| `admin` | Everything above, plus deleting projects/devices/account, managing tokens and changing the password. |

Uploading and deploying a script needs `write`, not `hardware`: it is the normal
agent workflow, and it restarts the device with the new script.

## Creating a scoped API token

The dashboard's **Tokens** page lets you tick the scopes (read + write are
pre-selected; `hardware` and `admin` are called out because they are more
powerful). The API is the same choice:

```bash
curl -X POST http://devicesdk.local:8080/v1/tokens \
  -H "Authorization: Bearer $SESSION_OR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"description": "ci", "scopes": ["read", "write"]}'
```

The response returns the raw token once; the list endpoint shows the scopes of
every token (`scopes: ["read", "write"]`). Creating a token requires `admin`.

## Denied requests

A request whose token lacks the required scope returns `403` with an actionable
body and a `WWW-Authenticate` header (RFC 6750) so MCP and OAuth clients can
react:

```http
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", error_description="This token lacks the hardware scope.", scope="hardware", resource_metadata="http://devicesdk.local:8080/.well-known/oauth-protected-resource"
```

```json
{
  "success": false,
  "error": "This request needs the `hardware` scope.",
  "code": "insufficient_scope",
  "required": ["hardware"],
  "granted": ["read", "write"],
  "hint": "This token has the scopes [read, write] but this action needs `hardware`. Create a new API token with the `hardware` scope on the dashboard's Tokens page, run `devicesdk login` (CLI tokens are admin), or, for MCP, restart the OAuth flow and grant `hardware` on the consent screen.",
  "docs": "https://docs.devicesdk.com/errors/insufficient_scope/"
}
```

MCP tools surface the same body as the tool result text with `isError: true`,
so an agent can read the hint and mint a broader token or ask its user.

## Upgrading from token-less versions

There is no legacy path. Every token issued before scopes existed (dashboard API
tokens, CLI tokens, OAuth access tokens and pending authorization codes) was
deleted by the scopes migration:

- Recreate API tokens on the dashboard's **Tokens** page, choosing scopes.
- Run `devicesdk login` again for the CLI.
- Reconnect MCP clients so they restart the OAuth flow.

Reusing an old raw value returns `401 invalid_token`. A token row that somehow
has no recorded scope is rejected with `401 token_scope_missing` and a hint;
it is never treated as `admin`.

## Related

- [Rate limits](../rate-limits/) - brute-force protection on auth endpoints.
- [Error: insufficient_scope](/errors/insufficient_scope/)
- [Error: token_scope_missing](/errors/token_scope_missing/)
