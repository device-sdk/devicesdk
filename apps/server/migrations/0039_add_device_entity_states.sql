-- Migration number: 0039    2026-12-11
-- Entity state persistence (plans/014, F3.5).
--
-- device_entity_states holds the history (janitor-pruned by time and capped
-- per device); device_entity_state_latest holds the last-known value per
-- (device, entity) and survives retention, so a quiet sensor still has a value
-- to replay to a new watcher and to show in the dashboard/CLI.
--
-- device_logs/device_kv use the same explicit-cleanup model: there is no FK to
-- devices, so deleting a device/project/user deletes these rows in the same
-- transaction (see deleteDevice/deleteProject/purgeUserData).
CREATE TABLE IF NOT EXISTS device_entity_states (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    value TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entity_states_device_entity_created
    ON device_entity_states(device_id, entity_id, created_at);

-- Retention and per-device overflow trimming scan by (device, time).
CREATE INDEX IF NOT EXISTS idx_entity_states_device_created
    ON device_entity_states(device_id, created_at);

-- Janitor retention deletes by created_at across all devices.
CREATE INDEX IF NOT EXISTS idx_entity_states_created
    ON device_entity_states(created_at);

CREATE TABLE IF NOT EXISTS device_entity_state_latest (
    device_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    value TEXT NOT NULL,
    source TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, entity_id)
);
