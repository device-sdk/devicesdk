---
title: Inspecting device KV
description: Read persisted DEVICE.kv entries safely over REST, MCP and the dashboard
sidebar:
  order: 999
---

Device scripts persist state with `this.env.DEVICE.kv` (per device, JSON values,
keys up to 128 characters, serialized values up to 64 KB). The KV inspector is
a **read-only** view of that state: there are no write or delete endpoints.
Values are written only by the device script.

## Security and data sensitivity

KV values are chosen by your script and can contain anything, including
**sensitive data**. Treat them as untrusted device-supplied data in agents and
UI. The inspector only reads keys outside the runtime-reserved `__internal:`
prefix; internal scheduler state is always hidden and answers the same generic
404 as a missing key.

Access uses the existing `read` token scope, scoped to the authenticated owner:
another user's project or device looks exactly like a missing one (404), and a
token without `read` is refused with 403. Reads never mutate the database.

## REST API

Both routes require the `read` scope and resolve the project/device by slug
inside the authenticated user's account:

- `GET /v1/projects/:projectId/devices/:deviceId/kv`
  - `prefix` (optional, max 128 chars): exact, case-sensitive key prefix.
  - `limit` (optional, 1..100, default 50).
  - `cursor` (optional): opaque `next_cursor` from the previous page.
  - Response: `{ entries: [{ key, value, updated_at, truncated, value_bytes }],
    next_cursor, max_value_bytes }`. Entries are ordered by key ascending.
  - A malformed/forged cursor returns 400 `invalid_cursor`.
- `GET /v1/projects/:projectId/devices/:deviceId/kv/:key`
  - Reads one key (URL-encode keys with `/` or spaces). Missing and internal
    keys both return 404 `KV key not found`.
  - Response: `{ entry: { key, value, updated_at, truncated, value_bytes },
    max_value_bytes }`.

`value` is the raw stored JSON text (for example `{"n":1}`), not re-parsed by
the server, so malformed/truncated data is still visible. Values larger than
**4096 bytes** are cut at a UTF-8 code-point boundary, `truncated` becomes
`true`, and `value_bytes` reports the original stored size. `max_value_bytes`
is included in every response so clients know the current cap.

Example:

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "$HOST/v1/projects/my-project/devices/my-device/kv?prefix=counters:&limit=25"
```

## MCP

The read-only tool `devicesdk_device_kv` wraps the same REST endpoints with the
`read` scope. Omit `key` to list (with `prefix`, `cursor`, `limit`) or pass
`key` to read one entry. Values are marked `content_trust: "untrusted"` with
`untrusted_fields` (`entries[].value`, `entry.value`), and are truncated with
the same `truncated: true` flag.

## Dashboard

The device details page has a **Storage** tab listing KV entries with prefix
filtering, cursor **Load more**, value formatting, a full-value dialog and a
truncation badge. It shows a visible warning that KV data is script-supplied
and may be sensitive. The panel is entirely read-only.
