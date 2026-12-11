---
"@devicesdk/server": patch
"@devicesdk/dashboard": patch
---

Password-confirmed destructive actions:

- New `POST /v1/auth/change-password` verifies the current password (argon2id),
  rejects a no-op change, and revokes every other session while keeping the
  one that performed the change (CLI/API tokens are left alone).
- `DELETE /v1/user/me` now requires the account password in the body, so a
  stolen session alone cannot destroy the account. A user row without a
  password hash is rejected with the same 401 rather than crashing.
- Both endpoints are rate-limited (10/min) before authentication runs; the
  `/v1/user/me` limit is scoped to `DELETE` so the dashboard's per-page-load
  `GET` is unaffected.
- Dashboard: an Account page "Change Password" form (current/new/confirm) and
  a password field in the delete-account dialog, showing "Password is
  incorrect." on a 401 instead of redirecting to login. A dead session is
  reported as an expired session (never as a wrong password), the success
  notice says API/CLI tokens remain valid, and the new-password maximum matches
  registration (256).
