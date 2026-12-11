-- Migration number: 0032    2026-12-11
-- user_sessions.token previously held the raw session token, so a database
-- dump yielded instantly replayable sessions. Bundled SQLite has no sha256(),
-- so existing rows cannot be re-hashed in SQL: delete them and force a one-time
-- re-login. New sessions are stored as HMAC-SHA256 hashes by the server
-- (foundation/tokenHash.ts), like CLI and API tokens.

DELETE FROM user_sessions;
