-- Migration number: 0035    2026-12-11
-- Token scopes (plans/016 F1.1). Every credential now carries an explicit
-- scope set (`read`, `write`, `hardware`, `admin`; admin implies the rest).
--
-- There is no legacy path: every token issued before this migration is
-- invalidated. Users create a new API token on the dashboard's Tokens page,
-- re-run `devicesdk login` for the CLI, and re-connect OAuth clients. A raw
-- operation that still finds a row with an empty scope set rejects it with
-- `token_scope_missing` (401) instead of guessing a default.
DELETE FROM tokens;
DELETE FROM cli_tokens;
DELETE FROM oauth_auth_codes;

-- NULL = no scope recorded (only possible for a row written by something that
-- bypassed the API); authenticateUser rejects it with 401 token_scope_missing.
ALTER TABLE tokens ADD COLUMN scope TEXT;
-- CLI device-code logins are issued to the user's own machine and get `admin`
-- (see src/endpoints/cli-auth/pollAuth.ts).
ALTER TABLE cli_tokens ADD COLUMN scope TEXT;
-- Scopes granted on the consent screen, carried from /oauth/authorize to
-- /oauth/token so the minted token keeps exactly what the user approved.
ALTER TABLE oauth_auth_codes ADD COLUMN scope TEXT;
