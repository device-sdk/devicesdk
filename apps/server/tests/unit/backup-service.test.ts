import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acquireRestoreLock,
	assertServerStopped,
	checkServerStopped,
	createIdentityExclusiveSync,
	existingServerShouldBlockBoot,
	findInterruptedRestores,
	identityFileState,
	identityIsLive,
	isProcessAlive,
	ownProcessIdentity,
	processLooksRecycled,
	readIdentity,
	readProcessStartTime,
	releaseRestoreLock,
	removeIdentityIfOwnedSync,
	restoreLockShouldBlockBoot,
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
/**
 * /proc-based identity checks are Linux-only; elsewhere the code falls back to
 * "assume alive" and these scenarios cannot be exercised.
 */
const linuxTest = process.platform === "linux" ? test : test.skip;

/** A pid that cannot be assigned: just above /proc/sys/kernel/pid_max. */
function deadPid(): number {
	try {
		const max = Number(
			readFileSync("/proc/sys/kernel/pid_max", "utf-8").trim(),
		);
		if (Number.isInteger(max) && max > 0) return max + 1;
	} catch {
		// no /proc: fall through to a value above every practical pid limit
	}
	return 2_147_483_647;
}

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dsdk-backup-unit-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("restore lock", () => {
	linuxTest("is exclusive while another bun/node process lives", async () => {
		const path = join(dir, ".restore.lock");
		// A live bun process that is not this one: looks like a real restore.
		const child = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 30000)"], {
			stdout: "ignore",
			stderr: "ignore",
		});
		try {
			await writeFile(path, JSON.stringify({ pid: child.pid, started_at: 0 }));
			await expect(
				acquireRestoreLock(path, { pid: process.pid, started_at: 2 }),
			).rejects.toThrow(/Another restore/);
			await releaseRestoreLock(path);
			// A stale lock (dead pid) is replaced.
			await writeFile(
				path,
				JSON.stringify({ pid: 999_999_999, started_at: 0 }),
			);
			await acquireRestoreLock(path, { pid: process.pid, started_at: 3 });
			expect(readIdentity(path)?.pid).toBe(process.pid);
			await releaseRestoreLock(path);
		} finally {
			child.kill();
			await child.exited;
		}
	});

	test("replaces a stale lock left by a dead process", async () => {
		const path = join(dir, ".restore.lock");
		await writeFile(path, JSON.stringify({ pid: deadPid(), started_at: 0 }));
		await acquireRestoreLock(path, { pid: process.pid, started_at: 1 });
		const identity = readIdentity(path);
		expect(identity?.pid).toBe(process.pid);
		await releaseRestoreLock(path);
	});

	linuxTest(
		"a lock with a live pid but a different starttime is stale",
		async () => {
			const child = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
			try {
				const path = join(dir, ".restore.lock");
				const starttime = readProcessStartTime(child.pid) as number;
				await writeFile(
					path,
					JSON.stringify({
						pid: child.pid,
						started_at: 0,
						starttime: starttime + 1,
					}),
				);
				await acquireRestoreLock(path, { pid: process.pid, started_at: 2 });
				expect(readIdentity(path)?.pid).toBe(process.pid);
				await releaseRestoreLock(path);
			} finally {
				child.kill();
				await child.exited;
			}
		},
	);

	linuxTest("a lock with a matching starttime still blocks", async () => {
		const child = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
		try {
			const path = join(dir, ".restore.lock");
			const starttime = readProcessStartTime(child.pid) as number;
			await writeFile(
				path,
				JSON.stringify({ pid: child.pid, started_at: 0, starttime }),
			);
			await expect(
				acquireRestoreLock(path, { pid: process.pid, started_at: 2 }),
			).rejects.toThrow(/Another restore/);
		} finally {
			child.kill();
			await child.exited;
		}
	});

	test("an unreadable lock file is refused with a recovery hint", async () => {
		const path = join(dir, ".restore.lock");
		await writeFile(path, "not json");
		await expect(
			acquireRestoreLock(path, { pid: process.pid, started_at: 1 }),
		).rejects.toThrow(/empty or unreadable/);
		// After the operator confirms and deletes it, acquisition works.
		await rm(path);
		await acquireRestoreLock(path, { pid: process.pid, started_at: 1 });
		expect(readIdentity(path)?.pid).toBe(process.pid);
		await releaseRestoreLock(path);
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

	linuxTest("liveness probes survive a recycled or foreign pid", () => {
		expect(isProcessAlive(process.pid)).toBe(true);
		expect(isProcessAlive(deadPid())).toBe(false);
		expect(isProcessAlive(0)).toBe(false);
	});

	linuxTest(
		"a live process whose cmdline is not bun/node still counts as the server",
		async () => {
			// A compiled server (or a wrapper) has an arbitrary cmdline: only the
			// recorded /proc starttime may decide whether the pid was recycled.
			const child = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
			try {
				const path = join(dir, "server.pid");
				const starttime = readProcessStartTime(child.pid);
				expect(starttime).not.toBeNull();
				await writeFile(
					path,
					JSON.stringify({ pid: child.pid, started_at: 0, starttime }),
				);
				const identity = readIdentity(path);
				expect(identity).not.toBeNull();
				expect(processLooksRecycled(identity as never)).toBe(false);
				expect(identityIsLive(identity as never)).toBe(true);
				const check = await checkServerStopped(path);
				expect(check.running?.pid).toBe(child.pid);
				expect(readIdentity(path)).not.toBeNull();
			} finally {
				child.kill();
				await child.exited;
			}
		},
	);

	linuxTest(
		"a recycled pid (starttime mismatch) is stale and cleaned up",
		async () => {
			const child = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
			try {
				const path = join(dir, "server.pid");
				const starttime = readProcessStartTime(child.pid) as number;
				await writeFile(
					path,
					JSON.stringify({
						pid: child.pid,
						started_at: 0,
						starttime: starttime + 1,
					}),
				);
				const identity = readIdentity(path);
				expect(processLooksRecycled(identity as never)).toBe(true);
				const check = await checkServerStopped(path);
				expect(check.running).toBeUndefined();
				expect(readIdentity(path)).toBeNull();
			} finally {
				child.kill();
				await child.exited;
			}
		},
	);

	linuxTest(
		"a record without starttime (or without /proc) assumes the process is alive",
		() => {
			// Legacy pid files carry no starttime; a missing /proc entry must never
			// be read as "recycled" (the failure mode stays a refusal, not two
			// servers on one DATA_DIR).
			expect(processLooksRecycled({ pid: process.pid, started_at: 0 })).toBe(
				false,
			);
			expect(identityIsLive({ pid: process.pid, started_at: 0 })).toBe(true);
			expect(processLooksRecycled({ pid: 999_999_999, started_at: 0 })).toBe(
				false,
			);
		},
	);

	linuxTest(
		"the identity written by this process carries its own starttime",
		() => {
			const identity = ownProcessIdentity("test");
			expect(identity.pid).toBe(process.pid);
			expect(identity.starttime).toBe(
				readProcessStartTime(process.pid) ?? undefined,
			);
			expect(processLooksRecycled(identity)).toBe(false);
		},
	);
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
	function service(keep: number, keepPreRestore = 3): BackupService {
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
			keepPreRestore,
			keepDaily: 0,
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

describe("retention budgets", () => {
	function service(keep: number, keepPreRestore: number): BackupService {
		const db = new Database(join(dir, "live.sqlite"));
		return {
			dataDir: dir,
			dbPath: join(dir, "live.sqlite"),
			db,
			scriptsDir: join(dir, "scripts"),
			backupsDir: join(dir, "backups"),
			keep,
			keepPreRestore,
			keepDaily: 0,
		};
	}

	async function make(svc: BackupService, id: string, at: number) {
		await mkdir(svc.backupsDir, { recursive: true });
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
	}

	test("pre-restore snapshots have their own budget and do not take normal slots", async () => {
		const svc = service(1, 2);
		try {
			// 4 pre-restore + 2 normal; both budgets are exceeded.
			for (let i = 0; i < 4; i++) {
				await make(
					svc,
					`pre-restore-20261213T10000${i}Z-aaaaaaaaaaaa`,
					1000 + i,
				);
			}
			await make(svc, "backup-20261213T110000Z-bbbbbbbbbbbb", 2000);
			await make(svc, "backup-20261213T120000Z-cccccccccccc", 3000);

			const removed = await pruneBackups(svc);
			expect(removed.sort()).toEqual([
				"backup-20261213T110000Z-bbbbbbbbbbbb",
				"pre-restore-20261213T100000Z-aaaaaaaaaaaa",
				"pre-restore-20261213T100001Z-aaaaaaaaaaaa",
			]);
			const left = (await listBackups(svc)).map((item) => item.id).sort();
			expect(left).toEqual([
				"backup-20261213T120000Z-cccccccccccc",
				"pre-restore-20261213T100002Z-aaaaaaaaaaaa",
				"pre-restore-20261213T100003Z-aaaaaaaaaaaa",
			]);
		} finally {
			svc.db.close();
		}
	});

	test("a zero pre-restore budget keeps every rollback point", async () => {
		const svc = service(1, 0);
		try {
			await make(svc, "pre-restore-20261213T100000Z-aaaaaaaaaaaa", 1000);
			await make(svc, "backup-20261213T110000Z-bbbbbbbbbbbb", 2000);
			await make(svc, "backup-20261213T120000Z-cccccccccccc", 3000);
			const removed = await pruneBackups(svc);
			expect(removed).toEqual(["backup-20261213T110000Z-bbbbbbbbbbbb"]);
			expect(
				(await listBackups(svc)).some((item) =>
					item.id.startsWith("pre-restore-"),
				),
			).toBe(true);
		} finally {
			svc.db.close();
		}
	});
});

describe("boot decisions", () => {
	linuxTest("a recycled server pid does not block the next boot", async () => {
		const child = Bun.spawn(["sleep", "30"], { stdout: "ignore" });
		try {
			const starttime = readProcessStartTime(child.pid) as number;
			const recycled = {
				pid: child.pid,
				started_at: 0,
				starttime: starttime + 1,
			};
			const live = { pid: child.pid, started_at: 0, starttime };
			expect(existingServerShouldBlockBoot(recycled)).toBe(false);
			expect(existingServerShouldBlockBoot(live)).toBe(true);
			// This process's own (stale) file never blocks its own boot.
			expect(existingServerShouldBlockBoot(ownProcessIdentity())).toBe(false);
			// A recycled restore lock does not block boot either.
			expect(restoreLockShouldBlockBoot(recycled)).toBe(false);
			expect(restoreLockShouldBlockBoot(live)).toBe(true);
			expect(restoreLockShouldBlockBoot(null)).toBe(false);
		} finally {
			child.kill();
			await child.exited;
		}
	});
});

describe("unusable pid/lock files", () => {
	test("an empty or corrupt record is reported with recovery instructions", async () => {
		const pidPath = join(dir, "server.pid");
		const lockPath = join(dir, ".restore.lock");
		for (const content of ["", "{", "null", "[]"]) {
			await writeFile(pidPath, content);
			expect(identityFileState(pidPath)).toBe("corrupt");
			const check = await checkServerStopped(pidPath);
			expect(check.corruptPidFile).toBe(true);
			await expect(assertServerStopped(pidPath)).rejects.toThrow(
				/empty or unreadable/,
			);
			await writeFile(lockPath, content);
			await expect(
				acquireRestoreLock(lockPath, { pid: process.pid, started_at: 0 }),
			).rejects.toThrow(/empty or unreadable/);
		}
		// A missing file is not corrupt.
		expect(identityFileState(join(dir, "absent.pid"))).toBe("missing");
	});
});
