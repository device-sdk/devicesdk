import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
	chmod,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import {
	assertSafeArchivePath,
	BACKUP_COUNTED_TABLES,
	BACKUP_SECRET_FILES,
	type BackupEntry,
	BackupError,
	type BackupManifest,
	checkBackupManifestForRestore,
	createSha256,
	entriesChecksum,
	kindForArchivePath,
	MAX_BACKUP_BYTES,
	MAX_BACKUP_FILES,
	writeBackupArchive,
} from "@devicesdk/core/backup";
import pkg from "../../package.json" with { type: "json" };
import type { ServerConfig } from "../config";
import { recordBackupFailure } from "../foundation/backupMetrics";

/**
 * Backup service behind `POST /v1/admin/backup` (plans/016 F6.1).
 *
 * What goes in and why:
 * - `data/devicesdk.sqlite`: `VACUUM INTO`, never a copy of the live file.
 *   Copying `devicesdk.sqlite` + `-wal` is only consistent if the writer is
 *   stopped; `VACUUM INTO` takes a read snapshot and writes a defragmented,
 *   self-contained database, so concurrent writes cannot produce a torn file.
 * - `data/.api-token-secret`: every API/CLI/OAuth token hash, session hash and
 *   device token hash is HMAC-SHA-256 of the token with this secret, and it is
 *   also the source for the key that encrypts secret project env vars. Restoring
 *   the database without it would invalidate every credential and force a
 *   reflash of every device (and make secret env vars undecryptable), so it
 *   belongs in the backup. The archive therefore contains key material for the
 *   secret env ciphertexts and must be treated as sensitive (encrypt off-site).
 * - `data/.ota-signing-key` and `data/tls/*`: created by F6.2/F6.3; included
 *   when present so the format does not need to change again.
 * - `scripts/...`: deployed script blobs written by FsBlobStore.
 * - `firmwares/`: excluded on purpose - a release cache re-downloaded at boot.
 * - `backups/` and `server.log`: excluded (the archive would nest and self
 *   inflate; the log is not state worth restoring).
 *
 * The database snapshot is taken first and the scripts are read right after.
 * Script blobs are written atomically (temp + rename) and only ever removed by
 * a purge, so the only inconsistency a concurrent write can cause is an extra
 * blob (harmless) or a blob that disappeared between snapshot and read (it is
 * skipped and the count mismatch is visible in the manifest).
 */

export const BACKUP_ID_PATTERN =
	/^(?:backup|daily|pre-restore)-\d{8}T\d{6}Z-[a-f0-9]{12}$/;
/** Archives the restore command writes before replacing state; never pruned. */
export const PRE_RESTORE_ID_PREFIX = "pre-restore";
/** Archives that the server creates by itself (see daily.ts). */
export const DAILY_ID_PREFIX = "daily";
type BackupIdPrefix = "backup" | "daily" | "pre-restore";
const BACKUP_FILE_SUFFIX = ".tar.gz";
const BACKUP_META_SUFFIX = ".json";
const TEMP_PREFIX = ".tmp-";

/** Extra DATA_DIR files carried into the archive when they exist (F6.2/F6.3). */
const TLS_DIR = "tls";

export interface BackupMetadata {
	id: string;
	/** Path relative to DATA_DIR, e.g. `backups/backup-...tar.gz`. */
	file: string;
	size: number;
	sha256: string;
	created_at: string;
	created_at_ms: number;
	encrypted: boolean;
	format_version: number;
	note: string | null;
	schema: { latest_migration: string | null; applied_count: number };
	counts: Record<string, number>;
	totals: { files: number; bytes: number };
	/** Snapshot files that disappeared before they could be copied. */
	missing_files: string[];
}

export interface BackupService {
	dataDir: string;
	dbPath: string;
	db: Database;
	scriptsDir: string;
	backupsDir: string;
	/** Normal archives kept after a successful backup; 0 disables pruning. */
	keep: number;
	/** Pre-restore snapshots kept; 0 disables pruning (they are rollback points). */
	keepPreRestore: number;
	/** Days of daily backups kept; 0 disables pruning. */
	keepDaily: number;
}

export function backupServiceFor(
	config: ServerConfig,
	db: Database,
): BackupService {
	return {
		dataDir: config.dataDir,
		dbPath: config.dbPath,
		db,
		scriptsDir: config.scriptsDir,
		backupsDir: config.backupsDir,
		keep: config.backupKeep,
		keepPreRestore: config.backupKeepPreRestore,
		keepDaily: config.dailyBackup.keep,
	};
}

export interface CreateBackupOptions {
	passphrase?: string | null;
	note?: string | null;
	now?: number;
	/** `pre-restore` archives are never pruned by BACKUP_KEEP. */
	idPrefix?: BackupIdPrefix;
}

/** Thrown when a backup is already running: the REST layer maps it to 409. */
export class BackupBusyError extends Error {
	constructor() {
		super("A backup is already running. Wait for it to finish.");
		this.name = "BackupBusyError";
	}
}

let backupInFlight = false;

/** True while one backup request is writing its archive. */
export function isBackupRunning(): boolean {
	return backupInFlight;
}

/** Resets the single-flight guard (tests only). */
export function resetBackupState(): void {
	backupInFlight = false;
}

export function backupId(
	now: number,
	prefix: BackupIdPrefix = "backup",
): string {
	const stamp = new Date(now)
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z");
	return `${prefix}-${stamp}-${randomBytes(6).toString("hex")}`;
}

function assertBackupId(id: string): void {
	if (!BACKUP_ID_PATTERN.test(id)) {
		throw new BackupError("invalid_format", "Invalid backup id");
	}
}

export function backupPath(service: BackupService, id: string): string {
	assertBackupId(id);
	return join(service.backupsDir, `${id}${BACKUP_FILE_SUFFIX}`);
}

function metadataPath(service: BackupService, id: string): string {
	assertBackupId(id);
	return join(service.backupsDir, `${id}${BACKUP_META_SUFFIX}`);
}

/** Counts rows in the tables that exist, so a restore can compare afterwards. */
export function tableCounts(db: Database): Record<string, number> {
	const existing = new Set(
		(
			db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
				name: string;
			}[]
		).map((row) => row.name),
	);
	const counts: Record<string, number> = {};
	for (const table of BACKUP_COUNTED_TABLES) {
		if (!existing.has(table)) continue;
		const row = db.query(`SELECT COUNT(*) AS count FROM "${table}"`).get() as {
			count: number;
		};
		counts[table] = row.count;
	}
	return counts;
}

export function schemaInfo(db: Database): {
	latest_migration: string | null;
	applied_count: number;
} {
	// A pre-restore snapshot may come from a directory whose database never
	// finished its first migration; that must not block the backup.
	const hasTable = db
		.query(
			"SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'migrations'",
		)
		.get();
	if (!hasTable) return { latest_migration: null, applied_count: 0 };
	const row = db
		.query("SELECT name FROM migrations ORDER BY id DESC LIMIT 1")
		.get() as { name: string } | null;
	const total = db.query("SELECT COUNT(*) AS count FROM migrations").get() as {
		count: number;
	};
	return { latest_migration: row?.name ?? null, applied_count: total.count };
}

interface CollectedFile {
	path: string;
	/** Stable copy inside the backup temp dir (never the live file). */
	absPath: string;
	size: number;
	sha256: string;
	mtime: number;
}

/**
 * Copies `source` to `dest` while hashing it, in a single pass. The copy is
 * what goes into the archive: a script overwritten or purged after this point
 * cannot change the bytes the manifest already committed to.
 */
async function copyAndHash(
	source: string,
	dest: string,
): Promise<{ size: number; sha256: string; mtime: number } | null> {
	let input: Awaited<ReturnType<typeof open>>;
	try {
		input = await open(source, "r");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
	const output = await open(dest, "w", 0o600);
	const hash = createSha256();
	const buffer = new Uint8Array(64 * 1024);
	let size = 0;
	try {
		for (;;) {
			const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;
			const chunk = buffer.subarray(0, bytesRead);
			hash.update(chunk);
			await output.write(chunk);
			size += bytesRead;
		}
		const info = await input.stat();
		return {
			size,
			sha256: hash.digest(),
			mtime: Math.floor(info.mtimeMs / 1000),
		};
	} finally {
		await output.close();
		await input.close();
	}
}

/** Single read pass over an already-stable file (the VACUUM INTO snapshot). */
async function hashStableFile(path: string): Promise<string> {
	const handle = await open(path, "r");
	const hash = createSha256();
	const buffer = new Uint8Array(64 * 1024);
	try {
		for (;;) {
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;
			hash.update(buffer.subarray(0, bytesRead));
		}
	} finally {
		await handle.close();
	}
	return hash.digest();
}

/** Walks `scripts/`, the secret files and `tls/` into hashed temp copies. */
async function collectFiles(
	service: BackupService,
	copyRoot: string,
	onMissing: (path: string) => void,
): Promise<CollectedFile[]> {
	const files: CollectedFile[] = [];

	const collect = async (rel: string, abs: string): Promise<void> => {
		const dest = join(copyRoot, rel);
		const copied = await copyAndHash(abs, dest);
		if (!copied) {
			// Vanished between listing and reading (e.g. a purge): keep the
			// archive complete for everything else and report it in the manifest.
			onMissing(rel);
			return;
		}
		files.push({ path: rel, absPath: dest, ...copied });
	};

	const walk = async (absDir: string, relDir: string): Promise<void> => {
		let entries: import("node:fs").Dirent[];
		try {
			entries = await readdir(absDir, { withFileTypes: true });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			throw error;
		}
		for (const entry of entries) {
			const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
			const abs = join(absDir, entry.name);
			if (entry.isDirectory()) {
				await walk(abs, rel);
				continue;
			}
			if (!entry.isFile()) continue; // never archive symlinks or sockets
			if (entry.name.endsWith(".tmp")) continue; // FsBlobStore temp files
			assertSafeArchivePath(rel);
			if (!kindForArchivePath(rel)) continue;
			await collect(rel, abs);
		}
	};

	await walk(service.scriptsDir, "scripts");

	for (const name of BACKUP_SECRET_FILES) {
		const abs = join(service.dataDir, name);
		try {
			const info = await stat(abs);
			if (!info.isFile()) continue;
			await collect(`data/${name}`, abs);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}

	await walk(join(service.dataDir, TLS_DIR), `data/${TLS_DIR}`);

	return files;
}

/**
 * Creates one archive under `DATA_DIR/backups/` and returns its metadata.
 * Single-flight: a second concurrent call throws BackupBusyError.
 */
export async function createBackup(
	service: BackupService,
	options: CreateBackupOptions = {},
): Promise<BackupMetadata> {
	if (backupInFlight) {
		recordBackupFailure();
		throw new BackupBusyError();
	}
	backupInFlight = true;
	try {
		return await createBackupExclusive(service, options);
	} catch (error) {
		recordBackupFailure();
		throw error;
	} finally {
		backupInFlight = false;
	}
}

async function createBackupExclusive(
	service: BackupService,
	options: CreateBackupOptions,
): Promise<BackupMetadata> {
	const now = options.now ?? Date.now();
	// A pre-restore snapshot stays next to the keys that it copies.
	if (!options.passphrase && options.idPrefix !== PRE_RESTORE_ID_PREFIX) {
		let hasSigningKey = true;
		try {
			await stat(join(service.dataDir, ".ota-signing-key"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			hasSigningKey = false;
		}
		if (hasSigningKey) {
			throw new BackupError(
				"passphrase_required",
				"This server has OTA signing keys. A backup that copies them must be encrypted: pass a passphrase (min 12 chars).",
			);
		}
	}
	const id = backupId(now, options.idPrefix);
	await mkdir(service.backupsDir, { recursive: true, mode: 0o700 });

	const tempDir = join(service.backupsDir, `${TEMP_PREFIX}${id}`);
	await mkdir(tempDir, { recursive: true, mode: 0o700 });
	const snapshotPath = join(tempDir, "devicesdk.sqlite");
	const copyRoot = join(tempDir, "files");
	const tempArchive = join(tempDir, `${id}${BACKUP_FILE_SUFFIX}`);
	const finalArchive = backupPath(service, id);
	const finalMeta = metadataPath(service, id);

	const missing: string[] = [];
	try {
		// 1. Consistent database snapshot. Bound parameter, no string splicing.
		service.db.query("VACUUM INTO ?1").run(snapshotPath);
		await chmod(snapshotPath, 0o600);

		// Counts and schema come from the *snapshot*, not the live database:
		// a write between VACUUM INTO and this point would otherwise make the
		// manifest describe rows the archive does not contain.
		const snapshotDb = new Database(snapshotPath, { readonly: true });
		let counts: Record<string, number>;
		let schema: { latest_migration: string | null; applied_count: number };
		try {
			counts = tableCounts(snapshotDb);
			schema = schemaInfo(snapshotDb);
		} finally {
			snapshotDb.close();
		}

		// 2. Files: copy + hash in one pass into the temp dir (the manifest is
		// written before the payload, so the hashes must exist first).
		const sqliteSha = await hashStableFile(snapshotPath);
		const sqliteInfo = await stat(snapshotPath);
		const files = await collectFiles(service, copyRoot, (path) =>
			missing.push(path),
		);
		files.unshift({
			path: "data/devicesdk.sqlite",
			absPath: snapshotPath,
			size: sqliteInfo.size,
			sha256: sqliteSha,
			mtime: Math.floor(now / 1000),
		});

		const entries: BackupEntry[] = files.map((file) => {
			const kind = kindForArchivePath(file.path);
			if (!kind) {
				throw new BackupError(
					"invalid_format",
					`Refusing to archive unsupported path: ${file.path}`,
					{ path: file.path },
				);
			}
			return {
				path: file.path,
				kind,
				size: file.size,
				sha256: file.sha256,
				mode: 0o600,
			};
		});

		if (entries.length > MAX_BACKUP_FILES) {
			throw new BackupError(
				"invalid_format",
				`Refusing to create a backup with ${entries.length} files (limit ${MAX_BACKUP_FILES}).`,
			);
		}
		const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
		if (totalBytes > MAX_BACKUP_BYTES) {
			throw new BackupError(
				"invalid_format",
				`Refusing to create a backup of ${totalBytes} bytes (limit ${MAX_BACKUP_BYTES}).`,
			);
		}

		const manifest: BackupManifest = {
			format: "devicesdk-backup",
			format_version: 1,
			created_at: new Date(now).toISOString(),
			created_at_ms: now,
			note: options.note?.slice(0, 500) ?? null,
			tool: { name: "@devicesdk/server", version: pkg.version },
			schema,
			encryption: { enabled: Boolean(options.passphrase) },
			counts,
			totals: {
				files: entries.length,
				bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
			},
			entries,
			entries_sha256: entriesChecksum(entries),
			...(missing.length > 0 ? { missing_files: [...missing].sort() } : {}),
		};

		await writeBackupArchive({
			path: tempArchive,
			manifest,
			files: files.map((file) => ({
				path: file.path,
				size: file.size,
				mode: 0o600,
				mtime: file.mtime,
				open: () => fileStream(file.absPath),
			})),
			passphrase: options.passphrase ?? null,
		});
		await chmod(tempArchive, 0o600);

		const archiveInfo = await stat(tempArchive);
		const archiveSha = await hashStableFile(tempArchive);

		const metadata: BackupMetadata = {
			id,
			file: `backups/${id}${BACKUP_FILE_SUFFIX}`,
			size: archiveInfo.size,
			sha256: archiveSha,
			created_at: manifest.created_at,
			created_at_ms: now,
			encrypted: manifest.encryption.enabled,
			format_version: manifest.format_version,
			note: manifest.note,
			schema,
			counts,
			totals: manifest.totals,
			missing_files: manifest.missing_files ?? [],
		};

		// 3. Sidecar metadata: the archive may be encrypted, so the list route
		// cannot open it without the passphrase. It records sizes/counts only.
		await writeFile(
			join(tempDir, `${id}${BACKUP_META_SUFFIX}`),
			`${JSON.stringify({ version: 1, backup: metadata }, null, 2)}\n`,
			{ mode: 0o600 },
		);

		await rename(tempArchive, finalArchive);
		await rename(join(tempDir, `${id}${BACKUP_META_SUFFIX}`), finalMeta);
		await chmod(finalArchive, 0o600);
		await chmod(finalMeta, 0o600);

		await pruneBackups(service);
		return metadata;
	} finally {
		await rm(tempDir, { recursive: true, force: true });
	}
}

async function* fileStream(path: string): AsyncGenerator<Uint8Array> {
	const handle = await open(path, "r");
	try {
		const buffer = new Uint8Array(64 * 1024);
		for (;;) {
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
			if (bytesRead === 0) return;
			yield buffer.slice(0, bytesRead);
		}
	} finally {
		await handle.close();
	}
}

/** Parses a sidecar; returns null for anything unexpected (never throws). */
function parseMetadata(raw: string): BackupMetadata | null {
	try {
		const parsed = JSON.parse(raw) as { version?: unknown; backup?: unknown };
		if (parsed.version !== 1 || !parsed.backup) return null;
		const backup = parsed.backup as BackupMetadata;
		if (
			typeof backup.id !== "string" ||
			!BACKUP_ID_PATTERN.test(backup.id) ||
			typeof backup.file !== "string" ||
			!backup.file.startsWith("backups/") ||
			typeof backup.sha256 !== "string" ||
			typeof backup.size !== "number" ||
			typeof backup.created_at_ms !== "number"
		) {
			return null;
		}
		return backup;
	} catch {
		return null;
	}
}

/** Lists archives newest first, from the sidecars written next to them. */
export async function listBackups(
	service: BackupService,
): Promise<BackupMetadata[]> {
	let names: string[];
	try {
		names = await readdir(service.backupsDir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const items: BackupMetadata[] = [];
	for (const name of names) {
		if (!name.endsWith(BACKUP_META_SUFFIX) || name.startsWith(TEMP_PREFIX)) {
			continue;
		}
		try {
			const raw = await readFile(join(service.backupsDir, name), "utf-8");
			const metadata = parseMetadata(raw);
			if (metadata) items.push(metadata);
		} catch {
			// A sidecar that cannot be read is skipped, not fatal.
		}
	}
	items.sort((a, b) => b.created_at_ms - a.created_at_ms);
	return items;
}

export async function readBackupMetadata(
	service: BackupService,
	id: string,
): Promise<BackupMetadata | null> {
	try {
		const raw = await readFile(metadataPath(service, id), "utf-8");
		return parseMetadata(raw);
	} catch {
		return null;
	}
}

/** Resolves a download path, refusing anything that is not our own archive. */
export async function resolveBackupDownload(
	service: BackupService,
	id: string,
): Promise<{ path: string; size: number } | null> {
	let path: string;
	try {
		path = backupPath(service, id);
	} catch {
		// An id that is not one of ours is "not found", never a 500.
		return null;
	}
	const root = resolve(service.backupsDir);
	const abs = resolve(path);
	if (!abs.startsWith(root + sep)) return null;
	try {
		const info = await stat(abs);
		if (!info.isFile()) return null;
		return { path: abs, size: info.size };
	} catch {
		return null;
	}
}

/**
 * The daily backups to delete: every one older than the last `keep` days that
 * have one, and all but the newest of each day, so that running it by hand
 * many times cannot push the older days out.
 */
export function expiredDailyBackups(
	ids: readonly string[],
	keep: number,
): string[] {
	if (keep <= 0) return [];
	const days = new Set<string>();
	return ids
		.filter((id) => id.startsWith(`${DAILY_ID_PREFIX}-`))
		.filter((id) => BACKUP_ID_PATTERN.test(id))
		.sort()
		.reverse()
		.filter((id) => {
			const day = id.split("-")[1].slice(0, 8);
			if (days.has(day) || days.size >= keep) return true;
			days.add(day);
			return false;
		});
}

/**
 * Deletes the oldest archives beyond their limits. Normal, daily and pre-restore
 * snapshots have separate budgets, so a pre-restore snapshot never occupies a
 * `BACKUP_KEEP` slot (and vice versa); 0 disables pruning for that kind.
 */
export async function pruneBackups(service: BackupService): Promise<string[]> {
	const items = await listBackups(service);
	const isPreRestore = (id: string) =>
		id.startsWith(`${PRE_RESTORE_ID_PREFIX}-`);
	const normal = items.filter((item) => item.id.startsWith("backup-"));
	const preRestore = items.filter((item) => isPreRestore(item.id));
	const removed: string[] = [];
	const drop = async (id: string): Promise<void> => {
		await rm(backupPath(service, id), { force: true });
		await rm(metadataPath(service, id), { force: true });
		removed.push(id);
	};
	if (service.keep > 0) {
		for (const item of normal.slice(service.keep)) await drop(item.id);
	}
	if (service.keepPreRestore > 0) {
		for (const item of preRestore.slice(service.keepPreRestore)) {
			await drop(item.id);
		}
	}
	const ids = items.map((item) => item.id);
	for (const id of expiredDailyBackups(ids, service.keepDaily)) await drop(id);
	return removed;
}

/**
 * Restore support shared with `restore.ts`: rejects an archive whose schema is
 * newer than this binary (migrations are forward-only, so restoring a newer
 * database into an older server would corrupt it).
 */
export function checkRestoreCompatibility(
	manifest: BackupManifest,
	migrations: readonly string[],
): void {
	checkBackupManifestForRestore(manifest, migrations);
}
