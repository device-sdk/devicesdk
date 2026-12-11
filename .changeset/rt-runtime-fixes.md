---
"@devicesdk/server": patch
---

Runtime fixes: a cron fire queued behind a busy handler is skipped when the device goes offline instead of firing later, `connected_seconds` accrues periodically while a device stays connected (surviving a crash and spreading across metric buckets), and the per-device KV enforces documented limits: keys up to 128 characters and JSON-serialized values up to 64 KB.
