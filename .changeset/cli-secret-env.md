---
"@devicesdk/cli": minor
---

Support secret project environment variables in `devicesdk env`:

- `devicesdk env set` gains `--secret` (mark every pair in the call secret,
  encrypted at rest) and `--no-secret` (clear the flag). Without either flag,
  new keys are non-secret and existing keys keep their current secret state.
- `devicesdk env list` shows a `SECRET` column (`yes`/`no`) and `--json`
  exposes `secret` per var alongside `key` and `updatedAt`.
- `env set --json` now returns `keys` and `secretKeys` from the server response;
  `secretKeys` is `null` when the server omits `secret_keys` (the secret state
  is reported as unknown, not assumed non-secret).
- `--secret` and `--no-secret` together fail with exit 1 and a JSON error in
  `--json` mode.
- Values are never printed to stdout, logs or error messages.
