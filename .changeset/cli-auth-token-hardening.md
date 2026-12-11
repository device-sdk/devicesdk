---
"@devicesdk/server": patch
"@devicesdk/cli": patch
---

Harden the CLI device-code token endpoints:

- Request bodies for `poll`, `refresh` and `revoke` are validated with Zod
  (bounded string lengths) and rejected with a consistent `Invalid request body.`
  instead of ad-hoc missing-field checks.
- The advertised `expires_in` stays at 24 hours, now documented as the refresh
  interval (the CLI refreshes in the last 5 minutes of that window); the row's
  real TTL remains 30 days (`CLI_TOKEN_TTL_SECONDS`, matching
  `cli_tokens.expires_at`). Both values are now explicit and tested.
- The user code is generated with `randomInt` instead of modulo on random bytes,
  removing the bias toward the start of the alphabet (format unchanged).
- `revoke` reports `revoked: false` when no matching token was deleted instead
  of always claiming success.

`devicesdk logout` now sends the refresh token in the revoke body, so it works
against servers that require it.
