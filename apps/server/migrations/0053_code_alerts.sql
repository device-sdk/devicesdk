-- Alerts by value that come with a script version (`alerts` in devicesdk.ts).
--
-- device_scripts.alerts: JSON list. A deploy or a rollback to the version
-- applies it.
-- device_alert_rules.origin:
--   manual   added in the dashboard, the API or MCP; a deploy leaves it alone.
--   code     came with a version; the next deploy can remove it.
--   adopted  was manual when a version with the same alert arrived. It counts
--            as code, but a rollback makes it manual again in place of removing it.
ALTER TABLE device_scripts ADD COLUMN alerts TEXT NOT NULL DEFAULT '[]';
ALTER TABLE device_alert_rules ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual';
