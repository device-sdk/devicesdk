-- OTA signing and trust history (plans/017 P2)
--
-- ota_trust_documents stores the exact signed trust_update bytes (never a
-- re-serialized copy) so an offline device can replay the history in order.
-- ota_manifests records signed release manifests and enforces one per
-- (target, build). ota_audit_log records admin OTA actions without secrets.

CREATE TABLE IF NOT EXISTS ota_trust_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trust_seq INTEGER NOT NULL UNIQUE,
    key_id TEXT NOT NULL,
    doc TEXT NOT NULL,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ota_manifests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target TEXT NOT NULL,
    build INTEGER NOT NULL,
    min_build INTEGER NOT NULL DEFAULT 0,
    key_id TEXT NOT NULL,
    manifest TEXT NOT NULL,
    signature TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(target, build)
);

CREATE INDEX IF NOT EXISTS idx_ota_manifests_target_build
    ON ota_manifests(target, build DESC);

CREATE TABLE IF NOT EXISTS ota_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    user_id TEXT,
    project_id TEXT,
    device_id TEXT,
    detail TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ota_audit_log_created
    ON ota_audit_log(created_at DESC);
-- Retention: recordOtaAudit prunes to the newest 10,000 rows. The index is
-- also used by the prune query.
