---
title: "Error: insufficient_scope"
description: The token authenticated but lacks the scope the route requires.
sidebar:
  label: insufficient_scope
  order: 999
---

## What it means

The credential on the request is valid, but its scopes do not include the one
the route needs. Nothing was changed: the check runs before the handler.

Response shape:

```json
{
  "success": false,
  "error": "This request needs the `hardware` scope.",
  "code": "insufficient_scope",
  "required": ["hardware"],
  "granted": ["read", "write"],
  "hint": "...",
  "docs": "https://docs.devicesdk.com/errors/insufficient_scope/"
}
```

The response also carries a `WWW-Authenticate` header:

```http
WWW-Authenticate: Bearer error="insufficient_scope", scope="hardware", resource_metadata="https://<server>:8080/.well-known/oauth-protected-resource"
```

## Scope needed by action

| Action | Scope |
| --- | --- |
| Read projects/devices/logs/metrics/scripts/env keys | `read` |
| Create or update projects, devices, env vars, upload/deploy scripts | `write` (scripts run on your devices, so this can execute code) |
| Send device commands (`POST .../command`) or download firmware | `hardware` |
| Delete a project/device/account, manage tokens, change password | `admin` |

## How to fix it

- **API token:** create a new one on the dashboard's **Tokens** page with the
  missing scope ticked (for example `hardware`). Existing tokens keep their
  scopes; editing them is not supported, so replace the token wherever it is
  stored.
- **CLI:** `devicesdk login` issues an `admin` token, which satisfies every
  scope.
- **MCP/OAuth:** restart the authorization flow and grant the missing scope on
  the consent screen. `admin` can never be granted through OAuth - use an API
  token or the dashboard for admin-only operations.

A related refusal is `403 session_required` from `/cli/auth` or
`/oauth/authorize`: those pages mint credentials (CLI admin tokens and OAuth
tokens), so they only accept a dashboard session. A Bearer token cannot approve
its own escalation - sign in to the dashboard in a browser instead.

## Related

- [Authentication and token scopes](/concepts/auth/)
- [`token_scope_missing`](../token_scope_missing/) - the credential predates scopes.
- [`invalid_token`](../invalid_token/) - the credential does not exist.
