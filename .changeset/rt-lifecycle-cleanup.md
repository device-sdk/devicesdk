---
"@devicesdk/server": patch
---

Delete `device_kv`, `device_logs`, `device_usage` rows and managed firmware tokens when a device, project or user is deleted. The database deletes run in the same transaction as the parent row, and the in-memory device session is destroyed (sockets closed, timers cleared, pending commands rejected) so a deleted device cannot keep logging or writing KV/usage; late writes from an in-flight handler are suppressed. Account purge also removes pending CLI and OAuth authorization codes, and deletes script blobs after the database commit.
