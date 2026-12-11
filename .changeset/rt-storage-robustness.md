---
"@devicesdk/server": patch
---

Harden server storage: write blobs atomically (temp file + rename) and hide/prune orphaned `*.tmp` files, make the blob-list cursor a continuation key instead of an offset so paginated deletes do not skip keys, isolate per-device failures in batch script uploads (reject an empty batch; a total failure is a non-2xx `success:false` response and per-device errors are generic instead of raw internals), key managed firmware tokens by project/device UUID and delete them with the device/project, run script pruning after the new blob is stored, apply migrations in one transaction with `busy_timeout`, and add indexes for log-retention and usage-bucket scans. Managed firmware tokens created by older releases (description keyed by device slug instead of `<project UUID>:<device UUID>`) are not swept automatically; revoke them manually if that firmware is no longer in use.
