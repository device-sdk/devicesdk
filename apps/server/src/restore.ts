#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isBackupError } from "@devicesdk/core/backup";
import { readPassphraseFile } from "./backup/lock";
import { recoverPendingRestores, restoreBackup } from "./backup/restore";

/**
 * Restore only needs the two paths below. Do not call loadConfig() here: it
 * creates DATA_DIR and writes `.api-token-secret` on first load, which would
 * turn `--dry-run` or a refused restore (missing passphrase, corrupt archive)
 * into a partial write to the target directory.
 */
function restorePaths(env: Record<string, string | undefined> = process.env): {
	dataDir: string;
	migrationsDir: string;
} {
	return {
		dataDir: env.DATA_DIR || "./data",
		migrationsDir:
			env.MIGRATIONS_DIR ||
			fileURLToPath(new URL("../migrations", import.meta.url)),
	};
}

/**
 * Offline restore command (plans/016 F6.1).
 *
 *   bun run restore -- <archive.tar.gz> [--passphrase-file <path>] [--force] [--dry-run]
 *   bun run restore -- --recover     (only roll back an interrupted restore)
 *
 * The server must be stopped: restore reads `DATA_DIR/server.pid` and refuses
 * to touch a DATA_DIR that a live process owns. `DATA_DIR`, `MIGRATIONS_DIR`
 * and `BACKUP_KEEP` are the same environment variables the server reads, so
 * pointing this command at a Docker bind mount works without the container:
 *
 *   DATA_DIR=/srv/devicesdk-data bun run restore -- /srv/backups/backup-....tar.gz --force
 *
 * Without `--force` it verifies the archive, prints the plan and exits with
 * code 3 when DATA_DIR already holds server state. Exit codes: 0 ok, 2 usage,
 * 3 refused (force required / server running / archive invalid).
 */

interface Args {
	archive: string | null;
	passphraseFile: string | null;
	force: boolean;
	dryRun: boolean;
	recover: boolean;
	help: boolean;
}

export function parseArgs(argv: string[]): Args {
	const args: Args = {
		archive: null,
		passphraseFile: null,
		force: false,
		dryRun: false,
		recover: false,
		help: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] as string;
		if (arg === "--help" || arg === "-h") {
			args.help = true;
		} else if (arg === "--force") {
			args.force = true;
		} else if (arg === "--dry-run") {
			args.dryRun = true;
		} else if (arg === "--recover") {
			args.recover = true;
		} else if (arg === "--passphrase-file") {
			const next = argv[++i];
			if (!next) throw new Error("--passphrase-file needs a path");
			args.passphraseFile = next;
		} else if (arg.startsWith("--passphrase-file=")) {
			args.passphraseFile = arg.slice("--passphrase-file=".length);
		} else if (arg.startsWith("-")) {
			throw new Error(`Unknown option: ${arg}`);
		} else if (args.archive) {
			throw new Error(`Unexpected argument: ${arg}`);
		} else {
			args.archive = arg;
		}
	}
	return args;
}

const USAGE = `Usage: bun run restore -- <archive.tar.gz> [options]

Restores a DeviceSDK backup. The server must be stopped.

Options:
  --passphrase-file <path>  File with the archive passphrase (encrypted backups)
  --force                   Replace existing DATA_DIR state (a pre-restore
                            backup of the current state is always written)
  --dry-run                 Verify the archive and print the plan, change nothing
  --recover                 Only roll back an interrupted restore (no archive)
  -h, --help                Show this help

Environment: DATA_DIR, MIGRATIONS_DIR, BACKUP_KEEP (same as the server).`;

export async function main(argv: string[]): Promise<number> {
	let args: Args;
	try {
		args = parseArgs(argv);
	} catch (error) {
		console.error(`Error: ${error instanceof Error ? error.message : error}`);
		console.error(USAGE);
		return 2;
	}
	if (args.help) {
		console.log(USAGE);
		return 0;
	}
	if (args.recover && (args.archive || args.dryRun || args.force)) {
		console.error("Error: --recover takes no archive, --dry-run or --force.");
		console.error(USAGE);
		return 2;
	}
	if (!args.recover && !args.archive) {
		console.log(USAGE);
		return 2;
	}
	if (args.archive && !existsSync(args.archive)) {
		console.error(`Error: archive not found: ${args.archive}`);
		return 2;
	}
	const config = restorePaths();
	if (args.recover) {
		try {
			const result = await recoverPendingRestores({
				dataDir: config.dataDir,
				log: (line) => console.log(line),
			});
			if (result.recovered.length === 0) {
				console.log("Nothing to recover.");
			} else {
				console.log(
					`Rolled back interrupted restore(s): ${result.recovered.join(", ")}. The server can start again.`,
				);
			}
			return 0;
		} catch (error) {
			console.error(`Error: ${error instanceof Error ? error.message : error}`);
			return 3;
		}
	}

	let passphrase: string | null = null;
	if (args.passphraseFile) {
		try {
			passphrase = await readPassphraseFile(args.passphraseFile);
		} catch (error) {
			console.error(
				`Error: cannot read passphrase file: ${
					error instanceof Error ? error.message : error
				}`,
			);
			return 2;
		}
	}

	const archivePath = args.archive;
	if (!archivePath) {
		console.log(USAGE);
		return 2;
	}
	try {
		const result = await restoreBackup({
			dataDir: config.dataDir,
			migrationsDir: config.migrationsDir,
			archivePath,
			passphrase,
			force: args.force,
			dryRun: args.dryRun,
			log: (line) => console.log(line),
		});
		if (!result.countsMatch) {
			console.warn(
				"Warning: row counts after restore do not match the manifest exactly (inspect the server).",
			);
		}
		if (result.recoveredRestores.length > 0) {
			console.log(
				`Rolled back interrupted restore(s) first: ${result.recoveredRestores.join(", ")}`,
			);
		}
		if (result.preRestoreBackup) {
			console.log(
				`Undo: restore backups/${result.preRestoreBackup}.tar.gz if needed. The server keeps the last BACKUP_KEEP_PRE_RESTORE of these.`,
			);
		}
		return 0;
	} catch (error) {
		if (isBackupError(error)) {
			console.error(`Error [${error.code}]: ${error.message}`);
			return 3;
		}
		console.error(`Error: ${error instanceof Error ? error.message : error}`);
		return 3;
	}
}

if (import.meta.main) {
	// Bun passes script args without a "--" separator into process.argv, so
	// both `bun run restore -- x` and `bun src/restore.ts x` work.
	const argv = process.argv.slice(2);
	main(argv).then((code) => process.exit(code));
}
