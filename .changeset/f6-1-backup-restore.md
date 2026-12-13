---
"@devicesdk/server": minor
"@devicesdk/core": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Add backup and offline restore for the self-hosted server (plans/016 F6.1).

- **Archive format** (`@devicesdk/core/backup`): a single `tar.gz` with a versioned
  `manifest.json` (format version, schema/migration point, timestamp, row counts,
  per-file size and SHA-256, plus a checksum over the entry list). Optional
  AES-256-GCM encryption with a scrypt-derived key. The reader is a strict
  ustar subset: absolute paths, `..`, backslashes, NUL bytes, symlinks,
  hardlinks and device/fifo entries are rejected, so an archive can never
  write outside its staging directory.
- **`POST /v1/admin/backup`** (admin scope, rate limited, one at a time)
  snapshots SQLite with `VACUUM INTO`, collects every deployed script and the
  token HMAC secret (`.api-token-secret`, so restored tokens, sessions and
  device credentials keep working) plus the future OTA/TLS secrets, and writes
  a `0600` archive under `DATA_DIR/backups/`. The firmware cache is excluded.
  `GET /v1/admin/backups` lists archives and `GET /v1/admin/backups/:id`
  streams one. Retention is `BACKUP_KEEP` (default 10, `0` keeps all).
- **Offline restore** (`bun run restore -- <archive>` in `apps/server`):
  refuses to run while a server owns `DATA_DIR`, refuses archives from a newer
  server, verifies every byte into a staging directory, runs
  `PRAGMA integrity_check`, takes an automatic pre-restore backup, swaps files
  with renames (rolling back on failure) and forward-migrates an older
  database. `--force` is required to overwrite existing state; `--dry-run`
  verifies without writing. There is deliberately no REST/MCP restore.
  The server writes `DATA_DIR/server.pid` and refuses to boot while a restore
  lock is held.
- **CLI**: `devicesdk backup create|list|download|verify` with the standard
  `--json` envelope; downloads stream and are checked against the server's
  SHA-256. **MCP**: `devicesdk_backup_create` (admin, `confirm`/`dry_run`) and
  `devicesdk_backup_list` (admin); the archive stays on the server and no tool
  accepts a passphrase.
- Review hardening: the archive is only considered valid after the gzip stream is drained
  to EOF (the GCM tag and CRC are verified even when the tar ends earlier), the container
  header is authenticated as AAD, scrypt is asynchronous and rejects hostile parameters,
  `verifyBackupArchive` always closes its streams, and manifest size/file limits are
  enforced. Restore takes the lock atomically before checking the server pid (the server
  mirrors the re-check), journals the swap and rolls back an interrupted restore, protects
  pre-restore snapshots from `BACKUP_KEEP`, moves the old `-wal`/`-shm` into the undo copy,
  reads counts/schema from the snapshot itself, copies+hashes scripts in one pass (recording
  `missing_files`), and `--dry-run` no longer writes to `DATA_DIR`.
- Verification round: closing a large archive mid-stream can no longer hang (the
  decompression pump wakes on destroy and `close()` has a hard time bound; regression tests
  cover `readBackupManifest`, aborted verification and double close on 3 MiB archives);
  a recycled pid or orphan lock is detected by comparing the process starttime recorded in
the pid/lock file (never by cmdline, so a compiled server is still recognised), and the boot/restore
  errors spell out how to recover; `bun run restore -- --recover` rolls back an interrupted
  restore (metadata and WAL/SHM included) and the boot message names it; pre-restore
  snapshots get their own `BACKUP_KEEP_PRE_RESTORE` budget; scrypt is capped at 128 MiB and
  hostile parameters are rejected before allocating. Note: the container header is now
  authenticated as AAD, so encrypted archives written by earlier builds of this branch do
  not open - there is no migration; take a new backup.
- Docs: a rewritten self-hosting backup/restore section (schema guard,
  staging, pre-restore snapshot, scheduling with a systemd user timer, off-site
  copies and file security) and a `devicesdk backup` CLI reference.
