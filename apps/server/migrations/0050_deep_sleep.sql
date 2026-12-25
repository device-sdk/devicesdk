-- Boards that sleep to save their battery.
--
-- sleeping_until: when the board should wake up. NULL while it is awake.
-- sleep_deadline: later than this, it did not wake up and counts as offline.
-- keep_awake: the script cannot send the board to sleep, so that it can be
-- updated or examined. Set through PUT /devices/:deviceId.
ALTER TABLE devices ADD COLUMN sleeping_until INTEGER;
ALTER TABLE devices ADD COLUMN sleep_deadline INTEGER;
ALTER TABLE devices ADD COLUMN keep_awake INTEGER NOT NULL DEFAULT 0;
