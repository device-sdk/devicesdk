-- Migration number: 0035    2026-12-11
-- Firmware capability handshake (F1.3): persist the protocol version, the
-- command capabilities and the limits the firmware announced on connect, so
-- the API/MCP/CLI can report and gate commands even while the device is
-- offline, and so a stale matrix survives a server restart.

ALTER TABLE devices ADD COLUMN protocol INTEGER;
ALTER TABLE devices ADD COLUMN capabilities TEXT;
ALTER TABLE devices ADD COLUMN limits TEXT;
