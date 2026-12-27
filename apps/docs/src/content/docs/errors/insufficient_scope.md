---
title: "Error: insufficient_scope"
description: The token is valid but does not have the scope that the request needs (HTTP 403); how to get read, write, hardware or admin.
sidebar:
  label: insufficient_scope
  order: 999
---

## What it means

Your token works, but it is not allowed to do this. The error names the scope
that is missing in `required`, and the scopes you have in `granted`. Nothing was
changed.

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

**Retry:** no. You need another token.

## How to fix it

The scopes of a token cannot be changed, so get a new one:

- **API token:** open **API Tokens** in the dashboard, create a token with the
  missing scope, and replace the old one where you use it.
- **MCP with browser login:** disconnect and connect again, and select the scope.
  `admin` cannot be given this way: use an API token.
- **CLI:** run `devicesdk login`. That login has all scopes. If `DEVICESDK_TOKEN`
  is set, the CLI uses that token instead.

## Which scope you need

| Scope | Needed to |
| --- | --- |
| `read` | See projects, devices, logs, state and metrics |
| `write` | Create and change things, set variables, deploy scripts and call their methods |
| `hardware` | Send commands to a device, download and update its firmware |
| `admin` | Delete projects and devices, and manage tokens, webhooks and backups. Includes the other three. |

## insufficient_role

The project belongs to another person, who shares it with you. With view access you
cannot change anything, and only the owner can delete, share, or manage webhooks and
device tokens. Another token does not help: ask the owner. See
[Sharing a project](/guides/sharing/#what-each-role-can-do).

## server_owner_only

A backup has the data of every account, and the standby keys control every device. So
only the owner of the server can use the backups and export those keys. The owner is the oldest account. Another token of your
account does not help: ask the owner.

## session_required

The pages that approve a CLI or MCP login answer `session_required` when you
open them with a token. Sign in to the dashboard in your browser and open them
again.

## Related

- [Scope reference](/concepts/auth/#scope-reference)
- [`token_scope_missing`](/errors/token_scope_missing/) - the token has no scopes at all.
