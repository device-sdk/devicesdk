import { existsSync, readFileSync, statSync } from "node:fs";
import { isBackupError, verifyBackupArchive } from "@devicesdk/core/backup";
import {
	type BackupMetadata,
	createBackup,
	type DailyBackupStatus,
	DeviceSDKApiError,
	downloadBackup,
	listBackups,
	runDailyBackup,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";

/**
 * `devicesdk backup` (plans/016 F6.1): create, list, download and verify
 * server backups with the standard JSON envelope.
 *
 * Restore is deliberately absent: it replaces the server's state, so it is an
 * offline command on the server host (`bun run restore`), never a CLI remote
 * call.
 */

const DOCS =
	"https://docs.devicesdk.com/guides/self-hosting/#backup-and-restore";

/**
 * Same shape the server enforces. Checked client-side too, because the id is
 * interpolated into the default output filename: ".." or a slash must never
 * reach the filesystem.
 */
const BACKUP_ID_PATTERN =
	/^(?:backup|daily|pre-restore)-\d{8}T\d{6}Z-[a-f0-9]{12}$/;

interface BackupOptions {
	json?: boolean;
	passphraseFile?: string;
	note?: string;
	out?: string;
}

function fail(
	message: string,
	options: BackupOptions,
	extra: { code?: string; hint?: string; docs?: string } = {},
): never {
	if (isJsonMode(options)) {
		emitJsonError(message, {
			code: extra.code,
			hint: extra.hint,
			docs: extra.docs ?? DOCS,
		});
	} else {
		console.error(`✗ ${message}`);
		if (extra.hint) console.error(`  ${extra.hint}`);
		if (extra.docs ?? DOCS) console.error(`  More: ${extra.docs ?? DOCS}`);
	}
	process.exit(EXIT.GENERIC);
}

/** Reads a passphrase file, refusing one that is group/world readable. */
function readPassphrase(path: string, options: BackupOptions): string {
	let info: ReturnType<typeof statSync>;
	try {
		info = statSync(path);
	} catch {
		fail(`Passphrase file not found: ${path}`, options, {
			code: "passphrase_file_missing",
		});
	}
	if ((info.mode & 0o077) !== 0) {
		console.error(
			`Warning: ${path} is readable by other users (mode ${(info.mode & 0o777).toString(8)}); chmod 600 it.`,
		);
	}
	const passphrase = readFileSync(path, "utf-8").replace(/\r?\n$/, "");
	if (passphrase.length < 12) {
		fail("The passphrase must be at least 12 characters.", options, {
			code: "passphrase_too_short",
		});
	}
	return passphrase;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function printBackup(backup: BackupMetadata): void {
	console.log(`✓ Backup ${backup.id}`);
	console.log(`  file      : ${backup.file}`);
	console.log(
		`  size      : ${formatBytes(backup.size)}${backup.encrypted ? " (encrypted)" : " (not encrypted)"}`,
	);
	console.log(`  sha256    : ${backup.sha256}`);
	console.log(
		`  schema    : ${backup.schema.latest_migration ?? "none"} (${backup.schema.applied_count} migrations)`,
	);
	console.log(
		`  contents  : ${backup.totals.files} files, ${formatBytes(backup.totals.bytes)}`,
	);
	const counts = Object.entries(backup.counts)
		.map(([table, count]) => `${table}=${count}`)
		.join(" ");
	if (counts) console.log(`  counts    : ${counts}`);
	console.log(`  next      : devicesdk backup download ${backup.id}`);
}

export async function backupCreate(options: BackupOptions = {}): Promise<void> {
	const token = await requireAuth();
	const passphrase = options.passphraseFile
		? readPassphrase(options.passphraseFile, options)
		: undefined;
	try {
		const backup = await createBackup(token, {
			passphrase,
			note: options.note,
		});
		if (isJsonMode(options)) {
			emitJsonSuccess({ backup });
		} else {
			printBackup(backup);
			if (!backup.encrypted) {
				console.log(
					"  note      : this archive is not encrypted. Copy it off-site only with a passphrase (--passphrase-file).",
				);
			}
		}
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (error.code === "backup_in_progress") {
				fail(error.message, options, {
					code: "backup_in_progress",
					hint: "A backup is already running on the server; wait for it to finish.",
				});
			}
			const code = error.code ?? "backup_failed";
			fail(error.message, options, {
				code,
				hint:
					error.hint ??
					(code === "passphrase_required"
						? "This server has OTA signing keys: pass --passphrase-file with a passphrase of at least 12 characters."
						: undefined),
				docs: error.docs,
			});
		}
		throw error;
	}
}

function printDaily(daily: DailyBackupStatus): void {
	if (!daily.enabled && !daily.last_success_at) {
		console.log("Daily backup: off (BACKUP_DAILY=false on the server)");
		return;
	}
	console.log(
		`Daily backup: ${daily.running ? "running now" : `last ${daily.last_success_at ?? "never"}`}${daily.next_at ? `, next ${daily.next_at}` : ""}`,
	);
	if (daily.error) console.log(`  ✗ failed: ${daily.error}`);
	for (const copy of daily.copies) {
		console.log(
			copy.error
				? `  ✗ copy to ${copy.target} failed: ${copy.error}`
				: `  ✓ copy to ${copy.target}: ${copy.at ?? "not yet"}`,
		);
	}
	if (!daily.own_passphrase) {
		console.log(
			"  The passphrase is in DATA_DIR/.backup-passphrase on the server. Keep a copy elsewhere.",
		);
	}
}

export async function backupRun(options: BackupOptions = {}): Promise<void> {
	const token = await requireAuth();
	const daily = await runDailyBackup(token);
	const failed = daily.error ?? daily.copies.find((c) => c.error)?.error;
	if (failed) {
		if (!isJsonMode(options)) printDaily(daily);
		fail(`The daily backup failed: ${failed}`, options, {
			code: "backup_failed",
		});
	}
	if (isJsonMode(options)) emitJsonSuccess({ daily });
	else printDaily(daily);
}

export async function backupList(options: BackupOptions = {}): Promise<void> {
	const token = await requireAuth();
	const result = await listBackups(token);
	if (isJsonMode(options)) {
		emitJsonSuccess(result);
		return;
	}
	if (result.daily) printDaily(result.daily);
	if (result.items.length === 0) {
		console.log("No backups on this server yet. Run: devicesdk backup create");
		return;
	}
	console.log(
		`Backups on this server (keeping ${result.keep === 0 ? "all" : result.keep}):\n`,
	);
	for (const backup of result.items) {
		const flags = [
			backup.encrypted ? "encrypted" : "NOT ENCRYPTED",
			formatBytes(backup.size),
		].join(", ");
		console.log(`  ${backup.id}`);
		console.log(
			`    ${new Date(backup.created_at_ms).toISOString()}  ${flags}  ${backup.totals.files} files`,
		);
		if (backup.note) console.log(`    ${backup.note}`);
	}
}

export async function backupDownload(
	id: string,
	options: BackupOptions = {},
): Promise<void> {
	if (!BACKUP_ID_PATTERN.test(id)) {
		fail(
			`"${id}" is not a backup id. Run \`devicesdk backup list\` to see the available ids.`,
			options,
			{ code: "invalid_backup_id" },
		);
	}
	const out = options.out ?? `${id}.tar.gz`;
	if (out === "-" && isJsonMode(options)) {
		fail("--json and --out - both write to standard output.", options, {
			code: "invalid_options",
			hint: "Download to a file with --out <file>, or leave out --json.",
		});
	}
	const token = await requireAuth();
	try {
		const result = await downloadBackup(token, id, out);
		if (isJsonMode(options)) {
			emitJsonSuccess(result);
			return;
		}
		if (out === "-") {
			// The archive was written to stdout; nothing else may be printed.
			return;
		}
		console.log(
			`✓ Downloaded ${id} to ${result.path} (${formatBytes(result.size)})`,
		);
		console.log(`  sha256: ${result.sha256}`);
		console.log(`  verify: devicesdk backup verify ${result.path}`);
	} catch (error) {
		if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
			fail(`Backup ${id} not found on this server.`, options, {
				code: "not_found",
				hint: "Run `devicesdk backup list` to see the available ids.",
			});
		}
		throw error;
	}
}

export async function backupVerify(
	file: string,
	options: BackupOptions = {},
): Promise<void> {
	if (!existsSync(file)) {
		fail(`File not found: ${file}`, options, { code: "file_not_found" });
	}
	const passphrase = options.passphraseFile
		? readPassphrase(options.passphraseFile, options)
		: undefined;
	try {
		const result = await verifyBackupArchive({ path: file, passphrase });
		if (isJsonMode(options)) {
			emitJsonSuccess({
				file,
				ok: true,
				encrypted: result.encrypted,
				manifest: result.manifest,
				verified: result.verified,
			});
			return;
		}
		console.log(`✓ ${file} is a valid DeviceSDK backup`);
		console.log(
			`  format    : v${result.manifest.format_version}${result.encrypted ? " (encrypted)" : ""}`,
		);
		console.log(
			`  created   : ${result.manifest.created_at} by ${result.manifest.tool.name} ${result.manifest.tool.version}`,
		);
		console.log(
			`  schema    : ${result.manifest.schema.latest_migration ?? "none"}`,
		);
		console.log(
			`  contents  : ${result.verified.files} files, ${formatBytes(result.verified.bytes)} (every SHA-256 matches)`,
		);
	} catch (error) {
		if (isBackupError(error)) {
			fail(error.message, options, { code: error.code });
		}
		throw error;
	}
}
