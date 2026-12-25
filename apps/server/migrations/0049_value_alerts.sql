-- Alerts by value: "temperature above 30 for 5 minutes".
--
-- value: JSON (number, string or boolean).
-- firing: 1 between the alert and the return to normal.
-- changing_since: when the value started to contradict `firing`. The rule
-- changes its state once this lasts for `for_ms`.
CREATE TABLE device_alert_rules (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    name TEXT,
    entity_id TEXT NOT NULL,
    condition TEXT NOT NULL,
    value TEXT NOT NULL,
    for_ms INTEGER NOT NULL DEFAULT 0,
    firing INTEGER NOT NULL DEFAULT 0,
    fired_at INTEGER,
    changing_since INTEGER,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

CREATE INDEX idx_device_alert_rules_device ON device_alert_rules(device_id);
