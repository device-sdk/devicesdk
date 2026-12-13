import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acquireRestoreLock,
	createIdentityExclusiveSync,
	findInterruptedRestores,
	isProcessAlive,
	readIdentity,
	releaseRestoreLock,
	removeIdentityIfOwnedSync,
} from "../../src/backup/lock";
import {
	type BackupService,
	listBackups,
	pruneBackups,
	schemaInfo,
} from "../../src/backup/service";

/**
 * plans/016 F6.1 review: the server/restore handshake, retention exceptions and
 * a snapshot-safe schema probe, without booting a server.
 */
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dsdk-backup-unit-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("restore lock", () => {
	test("is exclusive while another process lives", async () => {
		const path = join(dir, ".restore.lock");
		// pid 1 is alive; it is not our own pid, so the lock must not be stolen.
		await writeFile(path, JSON.stringify({ pid: 1, started_at: 0 }));
		await expect(
			acquireRestoreLock(path, { pid: process.pid, started_at: 2 }),
		).rejects.toThrow(/Another restore/);
		await releaseRestoreLock(path);
		// After release another restore can take it.
		await acquireRestoreLock(path, { pid: process.pid, started_at: 3 });
		expect(readIdentity(path)?.pid).toBe(process.pid);
		await releaseRestoreLock(path);
	});

	test("replaces a stale lock left by a dead process", async () => {
		const path = join(dir, ".restore.lock");
		await writeFile(path, JSON.stringify({ pid: 999_999_999, started_at: 0 }));
		await acquireRestoreLock(path, { pid: process.pid, started_at: 1 });
		const identity = readIdentity(path);
		expect(identity?.pid).toBe(process.pid);
		await releaseRestoreLock(path);
	});

	test("an unreadable lock file is treated as stale", async () => {
		const path = join(dir, ".restore.lock");
		await writeFile(path, "not json");
		await acquireRestoreLock(path, { pid: process.pid, started_at: 1 });
		expect(readIdentity(path)?.pid).toBe(process.pid);
	});
});

describe("server pid file", () => {
	test("is created exclusively and removed only by its owner", () => {
		const path = join(dir, "server.pid");
		expect(
			createIdentityExclusiveSync(path, { pid: process.pid, started_at: 1 }),
		).toBe(true);
		// A second boot on the same DATA_DIR cannot overwrite it.
		expect(
			createIdentityExclusiveSync(path, {
				pid: process.pid + 1,
				started_at: 2,
			}),
		).toBe(false);
		// Another process id must not remove it.
		expect(removeIdentityIfOwnedSync(path, process.pid + 1)).toBe(false);
		expect(readIdentity(path)?.pid).toBe(process.pid);
		expect(removeIdentityIfOwnedSync(path, process.pid)).toBe(true);
		expect(readIdentity(path)).toBeNull();
	});

	test("liveness probes survive a recycled or foreign pid", () => {
		expect(isProcessAlive(process.pid)).toBe(true);
		expect(isProcessAlive(999_999_999)).toBe(false);
		expect(isProcessAlive(0)).toBe(false);
	});
});

describe("interrupted restores", () => {
	test("are found by their undo directory", async () => {
		await mkdir(join(dir, ".restore-undo-abc"), { recursive: true });
		await mkdir(join(dir, ".restore-staging-abc"), { recursive: true });
		await mkdir(join(dir, "scripts"), { recursive: true });
		const found = findInterruptedRestores(dir);
		expect(found.map((restore) => restore.id)).toEqual(["abc"]);
	});
});

describe("retention", () => {
	function service(keep: number): BackupService {
		const db = new Database(join(dir, "live.sqlite"));
		db.exec(
			"CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at INTEGER NOT NULL)",
		);
		return {
			dataDir: dir,
			dbPath: join(dir, "live.sqlite"),
			db,
			scriptsDir: join(dir, "scripts"),
			backupsDir: join(dir, "backups"),
			keep,
		};
	}

	test("never prunes a pre-restore snapshot", async () => {
		const svc = service(1);
		try {
			await mkdir(svc.backupsDir, { recursive: true });
			const make = async (id: string, at: number) => {
				await writeFile(join(svc.backupsDir, `${id}.tar.gz`), "x");
				await writeFile(
					join(svc.backupsDir, `${id}.json`),
					JSON.stringify({
						version: 1,
						backup: {
							id,
							file: `backups/${id}.tar.gz`,
							size: 1,
							sha256: "a".repeat(64),
							created_at: new Date(at).toISOString(),
							created_at_ms: at,
							encrypted: false,
							format_version: 1,
							note: null,
							schema: { latest_migration: null, applied_count: 0 },
							counts: {},
							totals: { files: 1, bytes: 1 },
							missing_files: [],
						},
					}),
				);
			};
			await make("pre-restore-20261213T100000Z-aaaaaaaaaaaa", 1000);
			await make("backup-20261213T110000Z-bbbbbbbbbbbb", 2000);
			await make("backup-20261213T120000Z-cccccccccccc", 3000);

			const removed = await pruneBackups(svc);
			expect(removed).toEqual(["backup-20261213T110000Z-bbbbbbbbbbbb"]);
			const left = (await listBackups(svc)).map((item) => item.id);
			expect(left).toContain("pre-restore-20261213T100000Z-aaaaaaaaaaaa");
			expect(left).toContain("backup-20261213T120000Z-cccccccccccc");
			expect((await readdir(svc.backupsDir)).sort()).toEqual([
				"backup-20261213T120000Z-cccccccccccc.json",
				"backup-20261213T120000Z-cccccccccccc.tar.gz",
				"pre-restore-20261213T100000Z-aaaaaaaaaaaa.json",
				"pre-restore-20261213T100000Z-aaaaaaaaaaaa.tar.gz",
			]);
		} finally {
			svc.db.close();
		}
	});
});

describe("schemaInfo", () => {
	test("tolerates a database that never ran a migration", () => {
		const path = join(dir, "empty.sqlite");
		const db = new Database(path);
		try {
			expect(schemaInfo(db)).toEqual({
				latest_migration: null,
				applied_count: 0,
			});
		} finally {
			db.close();
		}
	});
});
