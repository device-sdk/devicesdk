---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
---

Add secret project environment variables and always-masked env values:

- New migration `0042_add_env_var_secret.sql` adds `secret INTEGER NOT NULL DEFAULT 0`
  to `project_env_vars`; existing rows stay non-secret with their values intact.
- `PUT /v1/projects/:projectId/env` accepts an optional `secret` flag (boolean for all
  vars, an array of keys, a per-key map, or `{ value, secret }` per var). Updating a
  key without the flag preserves its existing secret state. The response returns
  `count`, `keys` and `secret_keys` (never values).
- Secret values are encrypted at rest with AES-256-GCM using a key derived from
  `apiTokenSecret`, so backups/exports contain only ciphertext while restore and the
  device runtime still receive the real value. Non-secret and legacy rows remain
  plaintext.
- `GET .../env` returns `key`, `updated_at` and `secret` (still never any values).
  MCP `devicesdk_env_set` accepts the optional `secret` argument and
  `devicesdk_env_list` exposes the secret flag in its output schema.
- Dashboard project Settings now has an Environment Variables panel that masks all
  values and lets users create, update (including the secret flag) and delete keys.
