---
"@devicesdk/cli": patch
---

Request robustness for the CLI:

- Every API request now has a timeout (60s by default, 300s for script
  uploads) instead of hanging forever on a stalled server. A command's own
  abort signal is composed with the timeout instead of replacing it, so both
  are honored on every supported Node version.
- The credentials file is written atomically (temp file + rename) with `0600`
  permissions, and a corrupt file produces a clear re-login message instead of
  a silent "not logged in".
- `login` polls the device-code flow using the server's `expires_in` and
  `interval` (bounded) and retries transient failures instead of aborting with
  a stack trace; a denied request is reported as denied.
- Token refresh treats only `401` as session expiry, so rate limits and other
  server errors are surfaced instead of silently logging the user out.

- `logout` removes a corrupt credentials file instead of exiting on it, the
  temporary credentials file is pid-suffixed (no concurrent-clobber), and a
  `429` from the login poll endpoint is treated as transient.
