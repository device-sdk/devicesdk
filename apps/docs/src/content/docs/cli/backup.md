---
title: backup
description: Create, run, list, download and verify full server backups from the CLI
sidebar:
  order: 11
---

`devicesdk backup` exports the server's state as one archive: a consistent SQLite snapshot
(including OTA/trust history), every deployed script, and the server secrets: `.api-token-secret`,
the OTA signing keys (`.ota-signing-key*`) and `tls/` with the CA/leaf keys. Restore
is **not** a CLI command - it runs offline on the server host (`bun run restore`), because it
replaces the running state. The full procedure, including scheduling and off-site copies,
is in the [self-hosting guide](/guides/self-hosting/#backup-and-restore).

All subcommands accept `--json` and follow the standard envelope.

## `backup create`

```bash
devicesdk backup create --passphrase-file ~/.config/devicesdk-backup.pass
devicesdk backup create --passphrase-file ~/.config/devicesdk-backup.pass --note "before the 2.0 upgrade" --json
```

| Option | Description |
|---|---|
| `--passphrase-file <path>` | Encrypt the archive with AES-256-GCM (scrypt-derived key). The CLI warns when the file is readable by other users. |
| `--note <text>` | Label stored in the manifest (no secrets). |
| `--json` | Print `{ ok, command, data: { backup } }`. |

The archive is written by the **server** under `DATA_DIR/backups/` (mode `0600`) and its
metadata is returned: `id`, relative `file`, `size`, `sha256`, schema version, row counts
and file totals. One backup runs at a time; a second request fails with
`backup_in_progress`. Once the server has created OTA signing keys on first boot,
an unencrypted backup is refused with 400 `passphrase_required`; pass
`--passphrase-file` (at least 12 characters). Without OTA keys, an unencrypted archive
is still a secret, so only copy it off-site after encrypting it. The archive contains
`.api-token-secret`, which is also the key material for encrypted secret env vars: a
backup can decrypt those values even though the database stores only ciphertext.

Pruning is controlled by the server's `BACKUP_KEEP` (default 10; `0` keeps everything).

## `backup run`

```bash
devicesdk backup run
```

Runs the [daily backup](/guides/self-hosting/#daily-backup) now, with its copies to a folder or
S3. It replaces the daily backup of the same day. The command fails when the backup or one of
the copies fails, so it is the way to test the configuration. A copy that takes more than 8
seconds continues on the server: `backup list` shows the result.

## `backup list`

```bash
devicesdk backup list
devicesdk backup list --json
```

Shows the state of the daily backup and lists archives newest first from the server's metadata sidecars, so encrypted archives are
included (only sizes, hashes and counts are shown).

## `backup download`

```bash
devicesdk backup download backup-20261213T120000Z-0123456789ab
devicesdk backup download backup-... --out /mnt/usb/devicesdk.tar.gz
devicesdk backup download backup-... --out - > archive.tar.gz
```

The body is streamed (never buffered) and written with mode `0600`; the CLI verifies the
bytes against the server's `X-Backup-Sha256` header. `-o -` writes the archive to stdout for
pipes, in which case `--json` must not be used.

## `backup verify`

```bash
devicesdk backup verify backup-20261213T120000Z-0123456789ab.tar.gz
devicesdk backup verify archive.tar.gz --passphrase-file ~/.backup.pass --json
```

Verifies the container, the manifest's own checksum and the size/SHA-256 of **every** file
without contacting a server. Encrypted archives need the passphrase; a wrong one and a
tampered archive both fail (`passphrase_failed` vs `checksum_mismatch` / `corrupt_archive`).

## Restoring

On the server host, with the server stopped:

```bash
cd apps/server
DATA_DIR=/path/to/data bun run restore -- /backups/archive.tar.gz --force
```

Without `--force`, restore prints the plan and refuses to overwrite an existing `DATA_DIR`.
It verifies everything, writes an automatic pre-restore backup and swaps files atomically.
`--dry-run` verifies (including an integrity check) and prints the plan without writing to
`DATA_DIR` at all. If a restore was killed mid-swap, `bun run restore -- --recover` rolls it
back without touching the archive. See
[self-hosting → Backup and restore](/guides/self-hosting/#backup-and-restore).

To exercise the whole backup + restore path against two disposable instances without touching
real data, run `bun scripts/restore-drill.ts` from a repo checkout; see
[Automated restore drill](/guides/self-hosting/#automated-restore-drill).
