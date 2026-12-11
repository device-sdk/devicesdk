-- Migration number: 0038    2026-12-11
-- Observable script errors (plans/016 F3.6). User-code failures used to be
-- visible only in the server journal (or partially in device_logs); the
-- last error is now part of the device row so GET /status, the watcher status
-- event, MCP status/diagnostics and `devicesdk status` can show it without
-- reading logs.
--
-- NULL columns mean "this device never had a script error" (or the error
-- predates this migration). message is already sanitized/truncated by the
-- server before it is stored - see runtime/scriptErrors.ts.
ALTER TABLE devices ADD COLUMN last_error_message TEXT;
ALTER TABLE devices ADD COLUMN last_error_kind TEXT;
ALTER TABLE devices ADD COLUMN last_error_at INTEGER;
