---
"@devicesdk/server": patch
---

Delete `device_kv`, `device_logs` and `device_usage` rows when a device, project or user is deleted. The deletes run in the same transaction as the parent row, so deleting a device no longer leaves orphaned logs, KV entries or usage buckets behind.
