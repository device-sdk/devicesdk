-- Migration number: 0037    2026-12-11
-- Device tokens (plans/016 F1.2). Firmware no longer carries an account-wide
-- credential: the token minted on every firmware download is bound to one
-- (project, device) and has the dedicated `device` scope. It only authenticates
-- that device's WebSocket; anything else is refused with `device_token_scope`.
--
-- There is no legacy path: F1.1 issued account-wide `hardware` tokens without an
-- expiry for devices (OAuth tokens always have expires_at). Delete them so a
-- firmware flashed before this migration must be reflashed; the device then
-- receives a bound token on download.
DELETE FROM tokens
WHERE managed = 1 AND scope = 'hardware' AND expires_at IS NULL;

ALTER TABLE tokens ADD COLUMN project_id TEXT;
ALTER TABLE tokens ADD COLUMN device_id TEXT;

CREATE INDEX idx_tokens_project_device ON tokens(project_id, device_id);
