-- Incoming webhooks: an unauthenticated URL whose requests are signed with a
-- per-webhook secret and run one public method of a device script. The secret
-- is encrypted with the server secret (foundation/envSecrets.ts) because the
-- HMAC check needs it back in plaintext.
CREATE TABLE IF NOT EXISTS device_webhooks (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    method TEXT NOT NULL,
    secret TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_webhooks_device
    ON device_webhooks(device_id);
