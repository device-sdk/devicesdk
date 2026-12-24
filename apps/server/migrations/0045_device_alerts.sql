-- Offline/error alerts (webhook + ntfy, opt-in via ALERT_* env vars).
--
-- alerts_muted: per-device switch, set through PUT /devices/:deviceId.
-- offline_since: when the current outage started; survives a server restart.
-- offline_alerted_at: set once the offline alert was raised, so an outage
-- alerts exactly once and the matching recovery alert can be sent later.
ALTER TABLE devices ADD COLUMN alerts_muted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN offline_since INTEGER;
ALTER TABLE devices ADD COLUMN offline_alerted_at INTEGER;
