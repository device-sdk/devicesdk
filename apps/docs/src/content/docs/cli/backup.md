---
title: devicesdk backup
description: "Create, run, list, download and verify backups of the whole server with devicesdk backup, and the commands to restore one"
sidebar:
  order: 11
---

`devicesdk backup` saves the whole server in one archive: the database, the deployed scripts, and the keys and certificates. The server also makes a [daily backup](/guides/self-hosting/#daily-backup) by itself; use these commands to get a copy now or to check one.

The subcommands need a login or token of the [owner of the server](/guides/security/#account-model), with the `admin` scope, except `backup verify`, which only reads a local file. They all accept `--json`, and exit with `1` when they fail.

> An archive contains the secrets of your server. Encrypt it before you copy it to another place.

## `backup create`

```bash
devicesdk backup create --passphrase-file ~/.config/devicesdk-backup.pass
```

| Flag | Description |
|---|---|
| `--passphrase-file <path>` | File with the passphrase to encrypt the archive, at least 12 characters |
| `--note <text>` | Label for the archive. It is not encrypted, so don't put secrets in it |
| `--json` | Print `{ "backup": ... }` in `data`, with `id`, `file`, `size` and `sha256` |

You need the passphrase in practice: a server that has [firmware signing keys](/guides/ota-signing/), which it creates at its first start, refuses an unencrypted backup with `passphrase_required`.

The archive stays on the server, in `backups/` of the data directory. The server keeps the last 10; change this with `BACKUP_KEEP`. Only one backup runs at a time: a second one fails with `backup_in_progress`.

## `backup run`

```bash
devicesdk backup run
```

Runs the daily backup now, with its copies to a folder or to S3, and replaces the one of today. It fails when the backup or a copy fails, so use it to test the configuration. A copy that takes more than 8 seconds continues on the server; `backup list` shows its result.

## `backup list`

```bash
devicesdk backup list
```

Shows the state of the daily backup, and the archives on the server with the newest first.

## `backup download`

```bash
devicesdk backup download backup-20261213T120000Z-0123456789ab --out /mnt/usb/devicesdk.tar.gz
```

Downloads an archive by its id and checks its SHA-256. Without `-o, --out` it writes `<id>.tar.gz` in the current directory.

`--out -` writes the archive to stdout. It cannot be used with `--json`:

```bash
devicesdk backup download backup-20261213T120000Z-0123456789ab --out - > archive.tar.gz
```

## `backup verify`

```bash
devicesdk backup verify archive.tar.gz --passphrase-file ~/.config/devicesdk-backup.pass
```

Checks every file in a local archive against its checksum. It doesn't contact the server. It fails with `passphrase_failed` when the passphrase is wrong, and with `checksum_mismatch` or `corrupt_archive` when the archive is damaged.

## Restoring

To restore a backup you run a command on the server host, with the server stopped. The CLI has no command for it.

```bash
cd apps/server
DATA_DIR=/path/to/data bun run restore -- /backups/archive.tar.gz --dry-run
DATA_DIR=/path/to/data bun run restore -- /backups/archive.tar.gz --force
```

`--dry-run` checks the archive and shows the plan. `--force` replaces the data that exists; the command first makes a backup of it. If the restore was interrupted, `bun run restore -- --recover` goes back to the previous data.

See [Restore](/guides/self-hosting/#restore) for encrypted archives, Docker and the full procedure.
