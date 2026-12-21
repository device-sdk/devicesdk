---
"@devicesdk/core": patch
"@devicesdk/server": patch
"@devicesdk/docs": patch
---

Fix backup/restore of the full OTA key set and add an automated restore drill.

- Core: recognize every server secret file the backup writer emits under
  `data/` (`.api-token-secret`, `.ota-signing-key`, `.ota-signing-key.pub`,
  `.ota-signing-key.standby`, `.ota-signing-key.standby.pub`,
  `.ota-signing-key.standby.exported`) as a `secret` archive entry, and share
  that list through `BACKUP_SECRET_FILES`.
- Server: restore replaces every backing server secret file and no longer
  writes `.api-token-secret` into `DATA_DIR` while loading CLI config, so a
  refused restore or `--dry-run` leaves the target untouched.
- Tests/docs: add `scripts/restore-drill.ts` and an e2e drill covering an
  encrypted backup into a second disposable instance with secrets, API/device
  credentials, scripts, KV, OTA/TLS trust validation and negative cases.

Compatibility: backups created by the old writer with OTA signing keys (the
standby key files were recorded with `kind: null`) remain invalid and must be
regenerated with the fixed server; this change does not repair old archives.
