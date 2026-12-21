-- Migration number: 0044    2026-12-21
-- MCP dry_run/confirm plan binding (plans/025): server-stored, single-use
-- plan tokens bound to user, credential, tool, canonical args and state hash.
CREATE TABLE IF NOT EXISTS mcp_plan_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    credential TEXT NOT NULL,
    tool TEXT NOT NULL,
    args_hash TEXT NOT NULL,
    state_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mcp_plan_tokens_expires
    ON mcp_plan_tokens(expires_at);
