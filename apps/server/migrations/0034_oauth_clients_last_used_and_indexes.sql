-- Migration number: 0034    2026-12-11
-- OAuth clients had no usage signal, so the janitor could not tell a stale
-- registration from an actively used one (main had no oauth_clients sweep;
-- this column is what lets one be added safely). Add last_used_at, stamped on
-- every successful token exchange; existing rows are seeded with the MIGRATION
-- time (not created_at) so old-but-in-use clients are not deleted at once.
ALTER TABLE oauth_clients ADD COLUMN last_used_at INTEGER;
UPDATE oauth_clients
SET last_used_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE last_used_at IS NULL;

-- Indexes for the hot lookup paths: token_hash is consulted on every API-token
-- request (full table scan before), user_id backs list/count queries, and
-- expires_at is the janitor's sweep key for tokens and sessions.
CREATE INDEX IF NOT EXISTS idx_tokens_token_hash ON tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_tokens_user_id ON tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_tokens_expires_at ON tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);

-- rate_limits was created in 0015 but never read or written (the in-memory
-- limiter in src/foundation/rateLimit.ts is authoritative) - drop it.
DROP INDEX IF EXISTS idx_rate_limits_key;
DROP INDEX IF EXISTS idx_rate_limits_expires;
DROP TABLE IF EXISTS rate_limits;
