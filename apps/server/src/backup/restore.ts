import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm } from "node:fs/promises";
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
	releaseRestoreLock,
} from "./lock";
import { type BackupService, createBackup, tableCounts } from "./service";

/**
 * Offline restore (plans/016 F6.1).
 *
 * Restore is deliberately NOT a REST/MCP tool: it replaces the database,
 * the scripts and the server secrets, so it only runs as a local command with
 * the server stopped. The steps are ordered so a failure never leaves a
 * half-written DATA_DIR:
 *
 * 1. refuse when a server pid is alive or another restore holds the lock;
 * 2. read the manifest and refuse a newer schema (forward-only migrations);
 * 3. verify + extract into `DATA_DIR/.restore-staging-<id>/` (every entry is
 *    SHA-256 checked, paths validated, no symlinks);
 * 4. `PRAGMA integrity_check` and row counts on the extracted database;
 * 5. take an automatic pre-restore backup of the current state;
 * 6. swap with renames inside the same filesystem, keeping the previous files
 *    in `.restore-undo-<id>/` until every install succeeded;
 * 7. apply migrations that the archive predates, then compare counts.
 */

export interface RestoreOptions {
	dataDir: string;
	migrationsDir: string;
	archivePath: string;
	passphrase?: string | null;
	/** Required when DATA_DIR already holds a database or scripts. */
	force?: boolean;
	/** Verify, extract and print the plan without touching the target. */
	dryRun?: boolean;
	now?: number;
	log?: (line: string) => void;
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
}

const OPTIONAL_SECRET_FILES = [".api-token-secret", ".ota-signing-key"];

function archiveId(): string {
	return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Paths that a restore replaces, derived from what the archive carries. */
function replacementTargets(
	dataDir: string,
	manifest: BackupManifest,
): { rel: string; optional: boolean }[] {
	const rels = new Set<string>();
	for (const entry of manifest.entries) {
		const rel = dataDirRelativePath(entry.path);
		if (rel.startsWith("scripts/")) {
			rels.add("scripts");
			continue;
		}
		rels.add(rel.split("/")[0] ?? rel);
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
		`  replace : ${targets.map((target) => (target.optional ? `${target.rel} (optional)` : `${target.rel}`)).join(", ")}`,
		`  pre-restore backup: ${targetNotEmpty ? "yes, automatic" : "skipped (target is empty)"}`,
	];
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
	const pidPath = join(options.dataDir, "server.pid");
	const lockPath = join(options.dataDir, ".restore.lock");
	const stagingRoot = join(options.dataDir, `.restore-staging-${id}`);
	const undoRoot = join(options.dataDir, `.restore-undo-${id}`);

	const stale = await assertServerStopped(pidPath);
	if (stale.removedStalePidFile) {
		log("Removed a stale server.pid (no such process).");
	}
	await acquireRestoreLock(lockPath, {
		pid: process.pid,
		started_at: now,
		version: "restore",
	});

	let lockHeld = true;
	try {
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

		const targets = replacementTargets(options.dataDir, manifest);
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
		} else if (!options.force && !options.dryRun) {
			throw new BackupError(
				"force_required",
				`DATA_DIR already holds server state. Re-run with --force to replace it (a pre-restore backup is taken automatically).`,
			);
		}

		// 2. Verify + extract into staging.
		await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
		const stagedRoot = join(stagingRoot, "root");
		await mkdir(stagedRoot, { recursive: true, mode: 0o700 });
		let verified: { files: number; bytes: number };
		try {
			const result = await verifyBackupArchive({
				path: options.archivePath,
				passphrase: options.passphrase,
				onEntry: async (manifestEntry, entry) => {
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

		// 3. Integrity + counts on the extracted database.
		const stagedDbPath = join(stagedRoot, "devicesdk.sqlite");
		const stagedCounts = checkStagedDatabase(stagedDbPath, manifest);

		if (options.dryRun) {
			log("Dry run: archive verified, nothing was written to the target.");
			await rm(stagingRoot, { recursive: true, force: true });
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
			};
		}

		// 4. Automatic pre-restore backup of whatever is there now.
		let preRestoreBackup: string | null = null;
		if (targetNotEmpty) {
			const db = new Database(join(options.dataDir, "devicesdk.sqlite"));
			db.exec("PRAGMA busy_timeout = 5000");
			try {
				const service: BackupService = {
					dataDir: options.dataDir,
					dbPath: join(options.dataDir, "devicesdk.sqlite"),
					db,
					scriptsDir: join(options.dataDir, "scripts"),
					backupsDir: join(options.dataDir, "backups"),
					keep: 0,
				};
				const metadata = await createBackup(service, {
					note: "automatic pre-restore snapshot",
					now,
				});
				preRestoreBackup = metadata.id;
				log(`Pre-restore backup written: backups/${metadata.id}.tar.gz`);
			} finally {
				db.close();
			}
		}

		// 5. Swap with renames, keeping the previous files until it all worked.
		await mkdir(undoRoot, { recursive: true, mode: 0o700 });
		const undo: { from: string; to: string }[] = [];
		const installed: string[] = [];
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
						// WAL/SHM belong to the database that just moved away; a new
						// database must never be paired with a stale WAL.
						await rm(`${targetAbs}-wal`, { force: true });
						await rm(`${targetAbs}-shm`, { force: true });
					}
				}
				if (hasNew) {
					await rename(stagedAbs, targetAbs);
					installed.push(targetAbs);
				} else if (hadOld && target.optional) {
					log(
						`Warning: ${rel} existed in the target but not in the backup; it was moved to .restore-undo-${id}/`,
					);
				}
			}
		} catch (error) {
			// Roll back: remove what we installed, put the old files back.
			for (const path of installed.reverse()) {
				await rm(path, { recursive: true, force: true }).catch(() => {});
			}
			for (const move of undo.reverse()) {
				await rename(move.from, move.to).catch(() => {});
			}
			throw new BackupError(
				"corrupt_archive",
				`Restore failed while swapping files; the previous state was restored where possible (undo copy kept in ${undoRoot}): ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}

		// 6. Forward-migrate an older archive and compare counts.
		let appliedMigrations: string[] = [];
		let counts: Record<string, number> = stagedCounts.counts;
		let countsMatch = stagedCounts.match;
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

		await rm(stagingRoot, { recursive: true, force: true });
		await rm(undoRoot, { recursive: true, force: true });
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
		};
	} finally {
		await rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
		if (lockHeld) {
			lockHeld = false;
			await releaseRestoreLock(lockPath).catch(() => {});
		}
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
