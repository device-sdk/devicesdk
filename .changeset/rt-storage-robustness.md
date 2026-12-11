---
"@devicesdk/server": patch
---

Harden server storage: write blobs atomically (temp file + rename), make the blob-list cursor a continuation key instead of an offset so paginated deletes do not skip keys, isolate per-device failures in batch script uploads (and reject an empty batch), key managed firmware tokens by project/device UUID, run script pruning after the new blob is stored, apply migrations in one transaction with `busy_timeout`, and add indexes for log-retention and usage-bucket scans.
