-- Per-device OTA attempts (plans/017 P3).
CREATE TABLE IF NOT EXISTS ota_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    target TEXT NOT NULL,
    build INTEGER NOT NULL,
    nonce TEXT NOT NULL UNIQUE,
    manifest TEXT NOT NULL,
    signature TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'offered' CHECK(status IN ('offered','downloading','verifying','committed','failed','rolled_back')),
    bytes_served INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    result_code TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ota_attempts_device
    ON ota_attempts(device_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ota_attempts_one_active
    ON ota_attempts(device_id)
    WHERE status IN ('offered','downloading','verifying');
