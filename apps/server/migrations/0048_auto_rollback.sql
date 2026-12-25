-- Automatic rollback of a script version that fails right after its deploy.
--
-- verified_at: when this version last ran for a minute without failing. A
-- version that never did can be replaced by the last one that did.
-- auto_rollback: per-device switch, set through PUT /devices/:deviceId.
-- rollback_*: the version that was replaced, why and when. Cleared by a deploy.
ALTER TABLE device_scripts ADD COLUMN verified_at INTEGER;
ALTER TABLE devices ADD COLUMN auto_rollback INTEGER NOT NULL DEFAULT 1;
ALTER TABLE devices ADD COLUMN rollback_from TEXT;
ALTER TABLE devices ADD COLUMN rollback_reason TEXT;
ALTER TABLE devices ADD COLUMN rollback_at INTEGER;

UPDATE device_scripts SET verified_at = created_at
WHERE version_id IN (
  SELECT current_version_id FROM devices WHERE last_error_message IS NULL
);
