---
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Daily backups: the server creates one encrypted backup a day and keeps the last 7, with optional copies to another folder (`BACKUP_COPY_DIR`) or an S3-compatible bucket (`BACKUP_S3_*`). A failure is tried again every hour and sends an alert. `devicesdk backup run` and the MCP tool `devicesdk_backup_run` run it now, and `backup list` shows its state.

Fix: `bun run restore --force` works again on a server that has signing keys, which every server creates. It was refused with `passphrase_required`.
