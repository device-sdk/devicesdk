---
"@devicesdk/server": patch
---

OAuth client hygiene, missing indexes and CLI-token write throttling:

- Migration `0034` adds `oauth_clients.last_used_at` (a timestamp, not a counter),
  backfilled from `created_at`; the janitor now drops only clients unused for
  180 days instead of every registration older than the window, and a successful
  token exchange stamps the client.
- The OAuth token endpoint validates PKCE `code_verifier` length (43..128,
  RFC 7636) before the hash comparison.
- Adds the remaining hot-path indexes (`tokens.token_hash`, `tokens.user_id`,
  `tokens.expires_at`, `user_sessions.expires_at`) and drops the unused
  `rate_limits` table (the in-memory limiter is authoritative).
- `cli_tokens.last_used_at` is written at most once per 5 minutes instead of on
  every authenticated CLI request, and a bearer Authorization header must have
  whitespace after the scheme (`Bearertoken` is no longer accepted).
