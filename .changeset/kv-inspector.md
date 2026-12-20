---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": patch
---

Add a read-only device KV inspector:

- `GET /v1/projects/:projectId/devices/:deviceId/kv` lists user-visible
  `DEVICE.kv` entries ordered by key with an optional case-sensitive `prefix`,
  keyset `cursor` pagination (`limit` default 50, max 100), and a 4096-byte
  value cap that truncates with `truncated: true` and `value_bytes`.
- `GET .../kv/:key` reads one entry with the same truncation metadata and a
  generic 404 for missing or `__internal:` keys.
- Uses the existing `read` token scope and the owner-scoped project/device
  resolver, so cross-user and cross-device access returns 404 without leaks.
  All routes are GET-only; the inspector never writes.
- New read-only MCP tool `devicesdk_device_kv` (scope `read`) with untrusted
  value marking.
- Dashboard device Storage tab with prefix filter, cursor load-more, value
  formatting/full-view dialog, truncation badge and a sensitive-data warning.
