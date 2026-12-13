import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import {
	chmod,
	mkdir,
	mkdtemp,
	open,
	readdir,
	readFile,
	rename,
	rm,
	statfs,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
	BackupError,
	type BackupManifest,
	checkBackupManifestForRestore,
	dataDirRelativePath,
	readBackupManifest,
	verifyBackupArchive,
} from "@devicesdk/core/backup";
import { applyMigrations } from "../db/migrate";
import {
	acquireRestoreLock,
	assertServerStopped,
	checkServerStopped,
	findInterruptedRestores,
	type InterruptedRestore,
	ownProcessIdentity,
	releaseRestoreLock,
} from "./lock";
import { type BackupService, createBackup, tableCounts } from "./service";

/**
 * Offline restore (plans/016 F6.1).
 *
 * Restore is deliberately NOT a REST/MCP tool: it replaces the database, the
 * scripts and the server secrets, so it only runs as a local command with the
 * server stopped. The steps are ordered so a failure never leaves a
 * half-written DATA_DIR:
 *
 * 1. refuse when a server pid is alive, and roll back an interrupted restore
 *    (a previous run killed mid-swap leaves `.restore-undo-<id>/`);
 * 2. take the restore lock, then re-check the server pid (the server does the
 *    symmetric re-check, so both cannot proceed);
 * 3. read the manifest and refuse a newer schema (migrations are forward-only);
 * 4. verify + extract into a staging directory (every entry SHA-256 checked,
 *    paths validated, no symlinks), after checking free space;
 * 5. `PRAGMA integrity_check` and row counts on the extracted database;
 * 6. take an automatic pre-restore backup of the current state;
 * 7. swap with renames inside the same filesystem, journalled in
 *    `.restore-undo-<id>/`, keeping the previous files until every install and
 *    the migrations succeeded; on any failure the swap is rolled back.
 *
 * `--dry-run` never writes to DATA_DIR: no lock, no pid cleanup, no staging
 * inside it, and only the database is extracted (to a temp directory) for the
 * integrity check.
 */

export interface RestoreOptions {
	dataDir: string;
	migrationsDir: string;
	archivePath: string;
	passphrase?: string | null;
	/** Required when DATA_DIR already holds a database or scripts. */
	force?: boolean;
	/** Verify and print the plan without touching DATA_DIR. */
	dryRun?: boolean;
	now?: number;
	log?: (line: string) => void;
	/** Tests only: throws right after installing this target (rel path). */
	__faultAfterInstall?: string;
}

export interface RestoreResult {
	manifest: BackupManifest;
	encrypted: boolean;
	dryRun: boolean;
	plan: string[];
	verified: { files: number; bytes: number };
	counts: Record<string, number>;
	countsMatch: boolean;
	appliedMigrations: string[];
	preRestoreBackup: string | null;
	recoveredRestores: string[];
}

const OPTIONAL_SECRET_FILES = [".api-token-secret", ".ota-signing-key"];
const REQUIRED_TOP_LEVEL = new Set([
	"devicesdk.sqlite",
	"scripts",
	...OPTIONAL_SECRET_FILES,
	"tls",
]);

interface JournalTarget {
	rel: string;
	hadOld: boolean;
	hasNew: boolean;
}

interface RestoreJournal {
	version: 1;
	archive: string;
	started_at: number;
	targets: JournalTarget[];
}

function archiveId(): string {
	return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Paths that a restore replaces, derived from what the archive carries. */
function replacementTargets(
	manifest: BackupManifest,
): { rel: string; optional: boolean }[] {
	const rels = new Set<string>();
	for (const entry of manifest.entries) {
		const rel = dataDirRelativePath(entry.path);
		if (rel.startsWith("scripts/")) {
			rels.add("scripts");
			continue;
		}
		const top = rel.split("/")[0] ?? rel;
		if (!REQUIRED_TOP_LEVEL.has(top)) {
			throw new BackupError(
				"invalid_format",
				`Backup entry ${entry.path} maps to an unknown DATA_DIR path (${top})`,
			);
		}
		rels.add(top);
	}
	// The scripts directory is always replaced, so a database that expects no
	// script cannot be left pointing at a stale one.
	rels.add("scripts");
	for (const name of OPTIONAL_SECRET_FILES) rels.add(name);
	return [...rels]
		.sort()
		.map((rel) => ({ rel, optional: !manifestHasRel(manifest, rel) }));
}

function manifestHasRel(manifest: BackupManifest, rel: string): boolean {
	return manifest.entries.some((entry) => {
		const entryRel = dataDirRelativePath(entry.path);
		return entryRel === rel || entryRel.startsWith(`${rel}/`);
	});
}

function targetPath(dataDir: string, rel: string): string {
	const abs = resolve(dataDir, rel);
	const root = resolve(dataDir);
	if (abs !== root && !abs.startsWith(root + sep)) {
		throw new BackupError(
			"unsafe_path",
			`Restore target escapes DATA_DIR: ${rel}`,
		);
	}
	return abs;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function buildPlan(
	options: RestoreOptions,
	manifest: BackupManifest,
	encrypted: boolean,
	targets: { rel: string; optional: boolean }[],
	targetNotEmpty: boolean,
): string[] {
	const dbSize = manifest.entries.find(
		(entry) => entry.path === "data/devicesdk.sqlite",
	);
	const scripts = manifest.entries.filter((entry) => entry.kind === "script");
	const counts = Object.entries(manifest.counts)
		.map(([table, count]) => `${table}=${count}`)
		.join(" ");
	return [
		"Restore plan",
		`  archive : ${options.archivePath} (format v${manifest.format_version}, ${encrypted ? "encrypted" : "plain"})`,
		`  created : ${manifest.created_at} by ${manifest.tool.name} ${manifest.tool.version}`,
		`  schema  : ${manifest.schema.latest_migration ?? "none"} (${manifest.schema.applied_count} migrations)`,
		`  target  : ${options.dataDir}`,
		`  contents: ${manifest.totals.files} files, ${formatBytes(manifest.totals.bytes)} (database ${formatBytes(dbSize?.size ?? 0)}, ${scripts.length} scripts)`,
		`  counts  : ${counts}`,
		`  replace : ${targets.map((target) => (target.optional ? `${target.rel} (optional)` : target.rel)).join(", ")}`,
		`  pre-restore backup: ${targetNotEmpty ? "yes, automatic" : "skipped (target is empty)"}`,
	];
}

/**
 * Rolls back a restore that died mid-swap. The journal records which targets
 * existed before and which were installed, so recovery can put the old files
 * back and remove anything that had no predecessor.
 */
export async function recoverInterruptedRestore(
	dataDir: string,
	restore: InterruptedRestore,
	log: (line: string) => void = () => {},
): Promise<void> {
	const journalPath = join(restore.undoDir, "journal.json");
	let journal: RestoreJournal | null = null;
	try {
		journal = JSON.parse(
			await readFile(journalPath, "utf-8"),
		) as RestoreJournal;
	} catch {
		journal = null;
	}

	if (journal && Array.isArray(journal.targets)) {
		for (const target of journal.targets) {
			if (!REQUIRED_TOP_LEVEL.has(target.rel)) continue;
			const undoPath = join(restore.undoDir, target.rel);
			const targetAbs = targetPath(dataDir, target.rel);
			if (existsSync(undoPath)) {
				await rm(targetAbs, { recursive: true, force: true });
				await mkdir(dirname(targetAbs), { recursive: true, mode: 0o700 });
				await rename(undoPath, targetAbs);
				log(`Recovered ${target.rel} from the interrupted restore.`);
			} else if (!target.hadOld) {
				await rm(targetAbs, { recursive: true, force: true });
				log(`Removed partially installed ${target.rel}.`);
			}
			// hadOld with no undo copy: the move never happened, nothing to undo.
		}
		// WAL/SHM move aside with the database and are not journal targets of
		// their own; put them back next to the recovered database.
		for (const suffix of ["-wal", "-shm"]) {
			const sidecarUndo = join(restore.undoDir, `devicesdk.sqlite${suffix}`);
			if (!existsSync(sidecarUndo)) continue;
			const targetAbs = join(dataDir, `devicesdk.sqlite${suffix}`);
			await rm(targetAbs, { force: true });
			await rename(sidecarUndo, targetAbs);
			log(`Recovered devicesdk.sqlite${suffix}.`);
		}
	} else {
		// Journal missing (crash before it was written): best effort, move every
		// saved path back. Anything installed without a predecessor stays; that
		// window is one rename wide.
		log(
			"Interrupted restore has no journal; restoring saved files best-effort.",
		);
		await moveTreeBack(restore.undoDir, dataDir, log);
	}
	await rm(restore.undoDir, { recursive: true, force: true });
	log(`Cleared interrupted restore ${restore.id}.`);
}

async function moveTreeBack(
	undoDir: string,
	dataDir: string,
	log: (line: string) => void,
): Promise<void> {
	const walk = async (dir: string, rel: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
			const abs = join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(abs, entryRel);
				continue;
			}
			if (entry.name === "journal.json") continue;
			const target = targetPath(dataDir, entryRel);
			await rm(target, { recursive: true, force: true });
			await mkdir(dirname(target), { recursive: true, mode: 0o700 });
			await rename(abs, target);
			log(`Recovered ${entryRel}.`);
		}
	};
	await walk(undoDir, "");
}

/**
 * `bun run restore --recover`: rolls back nothing but an interrupted restore.
 * Same handshake as a real restore (pid check, exclusive lock, re-check) but
 * no archive is opened or written.
 */
export async function recoverPendingRestores(options: {
	dataDir: string;
	log?: (line: string) => void;
	now?: number;
}): Promise<{ recovered: string[] }> {
	const log = options.log ?? (() => {});
	const now = options.now ?? Date.now();
	const pidPath = join(options.dataDir, "server.pid");
	const lockPath = join(options.dataDir, ".restore.lock");

	await assertServerStopped(pidPath);
	await acquireRestoreLock(lockPath, {
		...ownProcessIdentity("recover"),
		started_at: now,
	});
	try {
		const running = await checkServerStopped(pidPath);
		if (running.running) {
			throw new BackupError(
				"server_running",
				`The server is running (pid ${running.running.pid}); stop it before recovering a restore.`,
			);
		}
		const pending = findInterruptedRestores(options.dataDir);
		if (pending.length === 0) {
			log("No interrupted restore to recover.");
			return { recovered: [] };
		}
		for (const item of pending) {
			await recoverInterruptedRestore(options.dataDir, item, log);
		}
		return { recovered: pending.map((item) => item.id) };
	} finally {
		await releaseRestoreLock(lockPath).catch(() => {});
	}
}

/**
 * Runs the restore. Throws BackupError with a stable code on refusal; the CLI
 * wrapper turns that into a non-zero exit and a readable message.
 */
export async function restoreBackup(
	options: RestoreOptions,
): Promise<RestoreResult> {
	const log = options.log ?? (() => {});
	const now = options.now ?? Date.now();
	const id = archiveId();
	const dryRun = options.dryRun === true;
	const pidPath = join(options.dataDir, "server.pid");
	const lockPath = join(options.dataDir, ".restore.lock");
	const stagingRoot = dryRun
		? await mkdtemp(join(tmpdir(), "devicesdk-restore-dryrun-"))
		: join(options.dataDir, `.restore-staging-${id}`);
	const undoRoot = join(options.dataDir, `.restore-undo-${id}`);

	// dry-run is read-only on DATA_DIR: no stale pid removal either.
	const stale = await assertServerStopped(pidPath, { removeStale: !dryRun });
	if (stale.removedStalePidFile) {
		log("Removed a stale server.pid (no such process).");
	}

	const recovered: string[] = [];
	const interrupted = findInterruptedRestores(options.dataDir);
	if (dryRun && interrupted.length > 0) {
		log(
			`Dry run: an interrupted restore is pending (${interrupted
				.map((item) => item.id)
				.join(", ")}); a real run rolls it back first.`,
		);
	}

	let lockHeld = false;
	if (!dryRun) {
		await acquireRestoreLock(lockPath, {
			...ownProcessIdentity("restore"),
			started_at: now,
		});
		lockHeld = true;
	}

	try {
		if (!dryRun) {
			// Re-check now that the lock exists: a server that booted between the
			// first check and the lock either refused to start (it re-checks the
			// lock) or is still alive, in which case this restore must stop.
			const running = await checkServerStopped(pidPath);
			if (running.running) {
				throw new BackupError(
					"server_running",
					`The server started while the restore was acquiring its lock (pid ${running.running.pid}). Stop it and retry.`,
				);
			}
			// Roll back any restore that died mid-swap before adding new state.
			for (const item of interrupted) {
				await recoverInterruptedRestore(options.dataDir, item, log);
				recovered.push(item.id);
			}
		}

		const migrations = (await readdir(options.migrationsDir))
			.filter((name) => name.endsWith(".sql"))
			.sort();
		if (migrations.length === 0) {
			throw new Error(
				`No migrations found in ${options.migrationsDir}; refusing to restore.`,
			);
		}

		// 1. Manifest first, so a too-new schema is refused before extracting.
		const { manifest, encrypted } = await readBackupManifest({
			path: options.archivePath,
			passphrase: options.passphrase,
		});
		checkBackupManifestForRestore(manifest, migrations);
		if (
			!manifest.entries.some((entry) => entry.path === "data/devicesdk.sqlite")
		) {
			throw new BackupError(
				"invalid_format",
				"Backup does not contain data/devicesdk.sqlite; nothing to restore.",
			);
		}

		const targets = replacementTargets(manifest);
		const targetNotEmpty = targets
			.filter((target) => !target.optional)
			.some((target) => existsSync(targetPath(options.dataDir, target.rel)));
		const plan = buildPlan(
			options,
			manifest,
			encrypted,
			targets,
			targetNotEmpty,
		);
		for (const line of plan) log(line);

		if (!targetNotEmpty) {
			log("Target DATA_DIR is empty: nothing to overwrite.");
		} else if (!options.force && !dryRun) {
			throw new BackupError(
				"force_required",
				"DATA_DIR already holds server state. Re-run with --force to replace it (a pre-restore backup is taken automatically).",
			);
		}

		// 2. Free space: extraction needs about the uncompressed manifest total.
		await assertEnoughSpace(
			dryRun ? tmpdir() : options.dataDir,
			manifest.totals.bytes,
			!dryRun,
		);

		// 3. Verify + extract into staging. A dry run extracts only the database
		// (for integrity_check) and hashes everything else in place.
		await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
		const stagedRoot = join(stagingRoot, "root");
		await mkdir(stagedRoot, { recursive: true, mode: 0o700 });
		let verified: { files: number; bytes: number };
		try {
			const result = await verifyBackupArchive({
				path: options.archivePath,
				passphrase: options.passphrase,
				onEntry: async (manifestEntry, entry) => {
					if (dryRun && manifestEntry.path !== "data/devicesdk.sqlite") {
						// verifyBackupArchive drains the entry for the digest.
						return;
					}
					const rel = dataDirRelativePath(manifestEntry.path);
					const dest = resolve(stagedRoot, rel);
					if (!dest.startsWith(resolve(stagedRoot) + sep)) {
						throw new BackupError(
							"unsafe_path",
							`Refusing to extract ${manifestEntry.path} outside the staging directory`,
						);
					}
					await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
					const handle = await open(dest, "w", 0o600);
					try {
						for await (const chunk of entry.chunks()) {
							await handle.write(chunk);
						}
					} finally {
						await handle.close();
					}
					await chmod(dest, 0o600);
				},
			});
			verified = result.verified;
			log(
				`Verified ${verified.files} files (${formatBytes(verified.bytes)}): manifest and every SHA-256 match.`,
			);
		} catch (error) {
			await rm(stagingRoot, { recursive: true, force: true });
			throw error;
		}

		// 4. Integrity + counts on the extracted database.
		const stagedDbPath = join(stagedRoot, "devicesdk.sqlite");
		const stagedCounts = checkStagedDatabase(stagedDbPath, manifest);

		if (dryRun) {
			log("Dry run: archive verified, nothing was written to the target.");
			return {
				manifest,
				encrypted,
				dryRun: true,
				plan,
				verified,
				counts: stagedCounts.counts,
				countsMatch: stagedCounts.match,
				appliedMigrations: [],
				preRestoreBackup: null,
				recoveredRestores: [],
			};
		}

		// 5. Automatic pre-restore backup of whatever is there now.
		let preRestoreBackup: string | null = null;
		if (targetNotEmpty) {
			const liveDbPath = join(options.dataDir, "devicesdk.sqlite");
			if (!existsSync(liveDbPath)) {
				// Scripts/secrets without a database: nothing usable to snapshot,
				// and creating an empty database here would be a side effect.
				log(
					"Pre-restore backup skipped: the target has no database (only scripts/secrets).",
				);
			} else {
				const db = new Database(liveDbPath);
				db.exec("PRAGMA busy_timeout = 5000");
				try {
					const service: BackupService = {
						dataDir: options.dataDir,
						dbPath: liveDbPath,
						db,
						scriptsDir: join(options.dataDir, "scripts"),
						backupsDir: join(options.dataDir, "backups"),
						keep: 0,
						keepPreRestore: 0,
					};
					const metadata = await createBackup(service, {
						note: "automatic pre-restore snapshot",
						now,
						idPrefix: "pre-restore",
					});
					preRestoreBackup = metadata.id;
					log(`Pre-restore backup written: backups/${metadata.id}.tar.gz`);
				} finally {
					db.close();
				}
			}
		}

		// 6. Swap with renames, journalled, keeping the previous files until the
		// migrations also succeeded.
		await mkdir(undoRoot, { recursive: true, mode: 0o700 });
		const journalTargets: JournalTarget[] = targets.map((target) => ({
			rel: target.rel,
			hadOld: existsSync(targetPath(options.dataDir, target.rel)),
			hasNew: existsSync(join(stagedRoot, target.rel)),
		}));
		await writeFile(
			join(undoRoot, "journal.json"),
			`${JSON.stringify(
				{
					version: 1,
					archive: options.archivePath,
					started_at: now,
					targets: journalTargets,
				} satisfies RestoreJournal,
				null,
				2,
			)}\n`,
			{ mode: 0o600 },
		);

		const undo: { from: string; to: string }[] = [];
		const installed: string[] = [];
		const rollback = async (): Promise<boolean> => {
			let clean = true;
			for (const path of [...installed].reverse()) {
				await rm(path, { recursive: true, force: true }).catch(() => {
					clean = false;
				});
			}
			for (const move of [...undo].reverse()) {
				await rename(move.from, move.to).catch(() => {
					clean = false;
				});
			}
			return clean;
		};

		let appliedMigrations: string[] = [];
		try {
			for (const target of targets) {
				const rel = target.rel;
				const targetAbs = targetPath(options.dataDir, rel);
				const stagedAbs = join(stagedRoot, rel);
				const hadOld = existsSync(targetAbs);
				const hasNew = existsSync(stagedAbs);
				if (!hadOld && !hasNew) continue;
				if (hadOld) {
					const undoPath = join(undoRoot, rel);
					await mkdir(dirname(undoPath), { recursive: true, mode: 0o700 });
					await rename(targetAbs, undoPath);
					undo.push({ from: undoPath, to: targetAbs });
					if (rel === "devicesdk.sqlite") {
						// WAL/SHM belong to the database that just moved away. They
						// move with it (and the rollback restores them) instead of
						// being deleted: a stale WAL must never be paired with the
						// restored database.
						for (const suffix of ["-wal", "-shm"]) {
							const sidecar = `${targetAbs}${suffix}`;
							if (existsSync(sidecar)) {
								const sidecarUndo = join(undoRoot, `${rel}${suffix}`);
								await rename(sidecar, sidecarUndo);
								undo.push({ from: sidecarUndo, to: sidecar });
							}
						}
					}
				}
				if (hasNew) {
					await rename(stagedAbs, targetAbs);
					installed.push(targetAbs);
					if (options.__faultAfterInstall === rel) {
						throw new Error("injected fault after install (test)");
					}
				} else if (hadOld && target.optional) {
					log(
						`Warning: ${rel} existed in the target but not in the backup; it was moved to .restore-undo-${id}/`,
					);
				}
			}

			// 7. Forward-migrate an older archive. A failure here is part of the
			// restore: roll the files back rather than leave a migrated mix.
			if (
				manifest.schema.latest_migration !== migrations[migrations.length - 1]
			) {
				const db = new Database(join(options.dataDir, "devicesdk.sqlite"));
				db.exec("PRAGMA foreign_keys = ON");
				db.exec("PRAGMA busy_timeout = 5000");
				try {
					appliedMigrations = applyMigrations(db, options.migrationsDir);
				} finally {
					db.close();
				}
				if (appliedMigrations.length > 0) {
					log(
						`Applied ${appliedMigrations.length} migration(s): ${appliedMigrations.join(", ")}`,
					);
				}
			}
		} catch (error) {
			const clean = await rollback();
			if (clean) {
				await rm(undoRoot, { recursive: true, force: true }).catch(() => {});
			}
			throw new BackupError(
				"corrupt_archive",
				clean
					? `Restore failed while swapping files; the previous state was fully restored: ${
							error instanceof Error ? error.message : String(error)
						}`
					: `Restore failed while swapping files and the rollback was incomplete; the undo copy is kept in ${undoRoot}: ${
							error instanceof Error ? error.message : String(error)
						}`,
			);
		}

		let counts: Record<string, number> = stagedCounts.counts;
		let countsMatch = stagedCounts.match;
		{
			const db = new Database(join(options.dataDir, "devicesdk.sqlite"), {
				readonly: true,
			});
			try {
				counts = tableCounts(db);
			} finally {
				db.close();
			}
			countsMatch = Object.entries(manifest.counts).every(
				([table, expected]) => counts[table] === expected,
			);
		}
		if (!countsMatch) {
			log(
				"Warning: row counts differ from the manifest; inspect the server (the pre-restore archive is the rollback path).",
			);
		}
		await rm(undoRoot, { recursive: true, force: true });

		await rm(stagingRoot, { recursive: true, force: true });
		await chmod(join(options.dataDir, "devicesdk.sqlite"), 0o600).catch(
			() => {},
		);

		log("Restore complete. Start the server again.");
		return {
			manifest,
			encrypted,
			dryRun: false,
			plan,
			verified,
			counts,
			countsMatch,
			appliedMigrations,
			preRestoreBackup,
			recoveredRestores: recovered,
		};
	} finally {
		await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
		if (lockHeld) {
			await releaseRestoreLock(lockPath).catch(() => {});
		}
	}
}

/** Refuses when the filesystem cannot hold the uncompressed archive. */
async function assertEnoughSpace(
	dir: string,
	requiredBytes: number,
	createDir: boolean,
): Promise<void> {
	if (createDir) await mkdir(dir, { recursive: true });
	let info: Awaited<ReturnType<typeof statfs>>;
	try {
		info = await statfs(dir);
	} catch {
		// Platform without statfs: the extraction itself still fails cleanly on
		// ENOSPC, so a missing probe must not block restore.
		return;
	}
	const free = info.bavail * info.bsize;
	const needed = requiredBytes + 64 * 1024 * 1024;
	if (free < needed) {
		throw new BackupError(
			"invalid_format",
			`Not enough free space to restore: ${formatBytes(requiredBytes)} of data plus margin needs ${formatBytes(
				needed,
			)}, ${formatBytes(free)} available in ${dir}.`,
		);
	}
}

/** Runs `PRAGMA integrity_check` and compares row counts with the manifest. */
function checkStagedDatabase(
	path: string,
	manifest: BackupManifest,
): { counts: Record<string, number>; match: boolean } {
	const db = new Database(path, { readonly: true });
	try {
		const rows = db.query("PRAGMA integrity_check").all() as {
			integrity_check: string;
		}[];
		const result = rows.map((row) => row.integrity_check).join("; ");
		if (result !== "ok") {
			throw new BackupError(
				"integrity_check_failed",
				`The extracted database failed PRAGMA integrity_check: ${result}`,
			);
		}
		const counts = tableCounts(db);
		const match = Object.entries(manifest.counts).every(
			([table, expected]) => counts[table] === expected,
		);
		return { counts, match };
	} finally {
		db.close();
	}
}
