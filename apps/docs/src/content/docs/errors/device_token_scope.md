---
title: "Error: device_token_scope"
description: A firmware credential was used outside the one device WebSocket it is bound to.
sidebar:
  label: device_token_scope
  order: 999
---

## What it means

The credential is a **device token**: firmware credentials are bound to exactly
one `(project, device)` and carry only the `device` scope. They exist to open
that device's WebSocket and nothing else. Any other route, another device's
socket, or another project returns `403`:

```json
{
  "success": false,
  "error": "Device tokens can only connect their own device WebSocket.",
  "code": "device_token_scope",
  "required": ["device"],
  "hint": "Download this device's firmware again (or rotate its token) and reflash it. Account operations need a dashboard session, API token or CLI token.",
  "docs": "https://docs.devicesdk.com/errors/device_token_scope/"
}
```

A device token can never read projects, send hardware commands, download
firmware, rotate tokens, join MCP or approve CLI/OAuth credentials.

## Common causes and fixes

- **The token was copied out of a firmware image and used as an API token.**
  That is not supported; use a dashboard session, CLI token or API token.
- **Firmware from another device/project was flashed.** Download this device's
  firmware (or rotate its token and reflash) so it carries a token bound to the
  right device.
- **The token is stale.** Rotating or downloading firmware revokes the previous
  token; a revoked value returns `401 invalid_token`, not this error.

## Related

- [Authentication and token scopes](/concepts/auth/)
- [`insufficient_scope`](../insufficient_scope/)
- [`token_scope_missing`](../token_scope_missing/)
