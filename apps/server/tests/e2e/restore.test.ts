import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type BackupManifest,
	entriesChecksum,
	openBackupArchive,
	sha256Hex,
	writeBackupArchive,
} from "@devicesdk/core/backup";
import {
	recoverInterruptedRestore,
	recoverPendingRestores,
	restoreBackup,
} from "../../src/backup/restore";
import { deviceScriptSource, TestServer, type TestUser } from "../harness";

/**
 * plans/016 F6.1: offline restore.
 *
 * The command must refuse to run while a server owns DATA_DIR, verify every
 * byte before touching the target, keep a pre-restore snapshot, and never let
 * an archive write outside its staging directory.
 */
const MIGRATIONS_DIR = fileURLToPath(
	new URL("../../migrations", import.meta.url),
);

let srv: TestServer;
let owner: TestUser;
let archive: string;
let workDir: string;
let apiToken: string;

async function extractArchive(
	path: string,
): Promise<{ manifest: BackupManifest; files: Map<string, Uint8Array> }> {
	const opened = await openBackupArchive({ path });
	const files = new Map<string, Uint8Array>();
	for await (const entry of opened.entries) {
		const chunks: Uint8Array[] = [];
		let total = 0;
		for await (const chunk of entry.chunks()) {
			chunks.push(chunk);
			total += chunk.byteLength;
		}
		const data = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			data.set(chunk, offset);
			offset += chunk.byteLength;
		}
		files.set(entry.header.path, data);
	}
	return { manifest: opened.manifest, files };
}

async function rebuildArchive(
	source: string,
	dest: string,
	mutate: (
		manifest: BackupManifest,
		files: Map<string, Uint8Array>,
	) => void | Promise<void>,
	options: { rehash?: boolean } = {},
): Promise<void> {
	const { manifest, files } = await extractArchive(source);
	await mutate(manifest, files);
	const entries = [...files.entries()].map(([path, data]) => ({
		path,
		size: data.byteLength,
		mode: 0o600,
		mtime: Math.floor(manifest.created_at_ms / 1000),
		open: async function* () {
			yield data;
		},
	}));
	const byPath = new Map(
		manifest.entries.map((entry) => [entry.path, entry] as const),
	);
	manifest.entries = entries.map((entry) => {
		const previous = byPath.get(entry.path);
		return {
			path: entry.path,
			kind: previous?.kind ?? "secret",
			size: entry.size,
			sha256:
				options.rehash === false && previous
					? previous.sha256
					: sha256Hex(files.get(entry.path) as Uint8Array),
			mode: 0o600,
		};
	});
	manifest.totals = {
		files: manifest.entries.length,
		bytes: manifest.entries.reduce((sum, entry) => sum + entry.size, 0),
	};
	manifest.entries_sha256 = entriesChecksum(manifest.entries);
	await writeBackupArchive({ path: dest, manifest, files: entries });
}

beforeAll(async () => {
	workDir = await mkdtemp(join(tmpdir(), "dsdk-restore-"));
	srv = await TestServer.start();
	owner = await srv.register({ email: "restore-owner@example.com" });
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "farm", name: "Farm" },
	});
	for (const device of ["pump", "gate"]) {
		await srv.post("/v1/projects/farm/devices", {
			token: owner.token,
			body: { device_id: device, name: device },
		});
		await srv.put(`/v1/projects/farm/devices/${device}/script`, {
			token: owner.token,
			body: { script: deviceScriptSource(), entrypoint: "Entry" },
		});
	}
	await srv.put("/v1/projects/farm/env", {
		token: owner.token,
		body: { vars: { PUMP_SECRET: "s3cret" } },
	});
	const created = await srv.post("/v1/tokens", {
		token: owner.token,
		body: { description: "restore-check", scopes: ["read"] },
	});
	apiToken = (created.body as { result: { token: string } }).result.token;

	const res = await srv.post("/v1/admin/backup", {
		token: owner.token,
		body: { note: "restore fixture" },
	});
	const backup = (res.body as { result: { backup: { file: string } } }).result
		.backup;
	const source = join(srv.services.config.dataDir, backup.file);
	archive = join(workDir, "fixture.tar.gz");
	await writeFile(archive, await readFile(source));
});

afterAll(async () => {
	await srv.stop();
	await rm(workDir, { recursive: true, force: true });
});

async function freshDir(): Promise<string> {
	return mkdtemp(join(tmpdir(), "dsdk-restore-target-"));
}

describe("restoreBackup", () => {
	test("restores into an empty DATA_DIR and keeps credentials valid", async () => {
		const target = await freshDir();
		try {
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
			});
			expect(result.dryRun).toBe(false);
			expect(result.encrypted).toBe(false);
			expect(result.countsMatch).toBe(true);
			expect(result.preRestoreBackup).toBeNull();
			expect(result.counts.devices).toBe(2);
			expect(result.counts.device_scripts).toBe(2);
			expect(result.counts.projects).toBe(1);

			// Database opens cleanly and kept its rows.
			const db = new Database(join(target, "devicesdk.sqlite"), {
				readonly: true,
			});
			try {
				const integrity = db.query("PRAGMA integrity_check").get() as {
					integrity_check: string;
				};
				expect(integrity.integrity_check).toBe("ok");
				const env = db
					.query("SELECT value FROM project_env_vars WHERE key = 'PUMP_SECRET'")
					.get() as { value: string };
				expect(env.value).toBe("s3cret");

				// The HMAC secret travelled, so the API token still authenticates:
				// recompute its hash with the restored secret and compare.
				const secret = (
					await readFile(join(target, ".api-token-secret"), "utf-8")
				).trim();
				const key = await crypto.subtle.importKey(
					"raw",
					new TextEncoder().encode(secret),
					{ name: "HMAC", hash: "SHA-256" },
					false,
					["sign"],
				);
				const signature = await crypto.subtle.sign(
					"HMAC",
					key,
					new TextEncoder().encode(apiToken),
				);
				const hash = Array.from(new Uint8Array(signature))
					.map((byte) => byte.toString(16).padStart(2, "0"))
					.join("");
				const row = db
					.query("SELECT 1 AS ok FROM tokens WHERE token_hash = ?1")
					.get(hash);
				expect(row).not.toBeNull();
			} finally {
				db.close();
			}

			// Every script version in the database has its blob on disk, 0600.
			const js: string[] = [];
			for (const userDir of await readdir(join(target, "scripts"))) {
				for (const projectDir of await readdir(
					join(target, "scripts", userDir),
				)) {
					for (const deviceDir of await readdir(
						join(target, "scripts", userDir, projectDir),
					)) {
						for (const file of await readdir(
							join(target, "scripts", userDir, projectDir, deviceDir),
						)) {
							if (file.endsWith(".js")) {
								js.push(
									join(target, "scripts", userDir, projectDir, deviceDir, file),
								);
							}
						}
					}
				}
			}
			expect(js.length).toBeGreaterThanOrEqual(2);
			for (const file of js) {
				const info = await stat(file);
				expect(info.mode & 0o777).toBe(0o600);
			}

			// No restore debris left behind.
			const leftovers = (await readdir(target)).filter((name) =>
				name.startsWith(".restore-"),
			);
			expect(leftovers).toEqual([]);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("restores every backed-up OTA secret file and removes stale ones", async () => {
		const withSecrets = join(workDir, "secrets.tar.gz");
		const ext = new TextEncoder();
		await rebuildArchive(archive, withSecrets, (_manifest, files) => {
			files.set("data/.ota-signing-key", ext.encode("active-private"));
			files.set("data/.ota-signing-key.pub", ext.encode("active-public"));
			files.set("data/.ota-signing-key.standby", ext.encode("standby-private"));
			files.set(
				"data/.ota-signing-key.standby.pub",
				ext.encode("standby-public"),
			);
			files.set("data/.ota-signing-key.standby.exported", ext.encode(""));
		});
		const target = await freshDir();
		try {
			await writeFile(
				join(target, ".ota-signing-key.standby.exported"),
				"stale-marker",
			);
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: withSecrets,
				force: true,
			});
			expect(result.countsMatch).toBe(true);
			expect(await readFile(join(target, ".ota-signing-key"), "utf-8")).toBe(
				"active-private",
			);
			expect(
				await readFile(join(target, ".ota-signing-key.pub"), "utf-8"),
			).toBe("active-public");
			expect(
				await readFile(join(target, ".ota-signing-key.standby"), "utf-8"),
			).toBe("standby-private");
			expect(
				await readFile(join(target, ".ota-signing-key.standby.pub"), "utf-8"),
			).toBe("standby-public");
			expect(
				await readFile(
					join(target, ".ota-signing-key.standby.exported"),
					"utf-8",
				),
			).toBe("");
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("refuses while a server pid is alive", async () => {
		const target = await freshDir();
		try {
			await writeFile(
				join(target, "server.pid"),
				JSON.stringify({ pid: process.pid, started_at: Date.now() }),
			);
			await expect(
				restoreBackup({
					dataDir: target,
					migrationsDir: MIGRATIONS_DIR,
					archivePath: archive,
				}),
			).rejects.toThrow(/server is still running/i);
			expect(existsSync(join(target, "devicesdk.sqlite"))).toBe(false);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("removes a stale pid file and refuses to overwrite without --force", async () => {
		const target = await freshDir();
		try {
			// First restore fills the directory.
			await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
			});
			await writeFile(
				join(target, "server.pid"),
				JSON.stringify({ pid: 999_999_999, started_at: 0 }),
			);
			await expect(
				restoreBackup({
					dataDir: target,
					migrationsDir: MIGRATIONS_DIR,
					archivePath: archive,
				}),
			).rejects.toMatchObject({ code: "force_required" });
			expect(existsSync(join(target, "server.pid"))).toBe(false);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("--force replaces the state and writes a pre-restore backup", async () => {
		const target = await freshDir();
		try {
			await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
			});
			// Mutate the restored state, then roll it back with the same archive.
			const db = new Database(join(target, "devicesdk.sqlite"));
			db.query("DELETE FROM devices WHERE device_slug = 'gate'").run();
			db.close();
			// Every real server has signing keys, and the snapshot has no passphrase.
			await writeFile(join(target, ".ota-signing-key"), "private");

			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				force: true,
			});
			expect(result.preRestoreBackup).toMatch(/^pre-restore-/);
			expect(result.countsMatch).toBe(true);
			const restored = new Database(join(target, "devicesdk.sqlite"), {
				readonly: true,
			});
			try {
				const gate = restored
					.query("SELECT 1 AS ok FROM devices WHERE device_slug = 'gate'")
					.get();
				expect(gate).not.toBeNull();
			} finally {
				restored.close();
			}
			const backups = await readdir(join(target, "backups"));
			expect(
				backups.some((name) => name === `${result.preRestoreBackup}.tar.gz`),
			).toBe(true);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("--dry-run verifies everything and changes nothing", async () => {
		const target = await freshDir();
		try {
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				dryRun: true,
			});
			expect(result.dryRun).toBe(true);
			expect(result.verified.files).toBeGreaterThan(0);
			expect(await readdir(target)).toEqual([]);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("migrates an archive taken at an older migration", async () => {
		// Build a genuine older database (first N migrations), archive it, then
		// restore: the command must forward-migrate it and still match counts.
		const migrations = (await readdir(MIGRATIONS_DIR))
			.filter((name) => name.endsWith(".sql"))
			.sort();
		const appliedCount = Math.max(1, migrations.length - 1);
		const oldDir = await mkdtemp(join(tmpdir(), "dsdk-old-db-"));
		let manifest: BackupManifest;
		try {
			const dbPath = join(oldDir, "devicesdk.sqlite");
			const db = new Database(dbPath);
			try {
				db.exec(
					"CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at INTEGER NOT NULL)",
				);
				for (const name of migrations.slice(0, appliedCount)) {
					db.exec(await readFile(join(MIGRATIONS_DIR, name), "utf-8"));
					db.query(
						"INSERT INTO migrations (name, applied_at) VALUES (?1, ?2)",
					).run(name, Date.now());
				}
			} finally {
				db.close();
			}
			const dbBytes = new Uint8Array(await readFile(dbPath));
			const entries = [
				{
					path: "data/devicesdk.sqlite",
					kind: "sqlite" as const,
					size: dbBytes.byteLength,
					sha256: sha256Hex(dbBytes),
					mode: 0o600,
				},
			];
			manifest = {
				format: "devicesdk-backup",
				format_version: 1,
				created_at: new Date().toISOString(),
				created_at_ms: Date.now(),
				note: null,
				tool: { name: "@devicesdk/server", version: "0.0.0-test" },
				schema: {
					latest_migration: migrations[appliedCount - 1] as string,
					applied_count: appliedCount,
				},
				encryption: { enabled: false },
				counts: {},
				totals: { files: 1, bytes: dbBytes.byteLength },
				entries,
				entries_sha256: entriesChecksum(entries),
			};
			await writeBackupArchive({
				path: join(workDir, "older.tar.gz"),
				manifest,
				files: [
					{
						path: "data/devicesdk.sqlite",
						size: dbBytes.byteLength,
						mode: 0o600,
						mtime: Math.floor(Date.now() / 1000),
						open: async function* () {
							yield dbBytes;
						},
					},
				],
			});
		} finally {
			await rm(oldDir, { recursive: true, force: true });
		}

		const target = await freshDir();
		try {
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: join(workDir, "older.tar.gz"),
			});
			expect(result.appliedMigrations).toEqual(migrations.slice(appliedCount));
			const db = new Database(join(target, "devicesdk.sqlite"), {
				readonly: true,
			});
			try {
				const total = db
					.query("SELECT COUNT(*) AS count FROM migrations")
					.get() as { count: number };
				expect(total.count).toBe(migrations.length);
			} finally {
				db.close();
			}
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("refuses an archive from a newer server", async () => {
		const future = join(workDir, "future.tar.gz");
		await rebuildArchive(archive, future, (manifest) => {
			manifest.schema = {
				latest_migration: "9999_from_the_future.sql",
				applied_count: manifest.schema.applied_count + 1,
			};
		});
		const target = await freshDir();
		try {
			await expect(
				restoreBackup({
					dataDir: target,
					migrationsDir: MIGRATIONS_DIR,
					archivePath: future,
				}),
			).rejects.toMatchObject({ code: "schema_too_new" });
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("refuses a tampered database and keeps the target untouched", async () => {
		const tampered = join(workDir, "tampered.tar.gz");
		await rebuildArchive(
			archive,
			tampered,
			(_manifest, files) => {
				const dbBytes = files.get("data/devicesdk.sqlite") as Uint8Array;
				dbBytes[Math.floor(dbBytes.length / 2)] ^= 0xff;
				// Keep the manifest hash stale on purpose: the verifier must notice.
			},
			{ rehash: false },
		);
		const target = await freshDir();
		try {
			await expect(
				restoreBackup({
					dataDir: target,
					migrationsDir: MIGRATIONS_DIR,
					archivePath: tampered,
				}),
			).rejects.toMatchObject({ code: "checksum_mismatch" });
			expect(await readdir(target)).toEqual([]);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});
});

describe("restore resilience (plans/016 F6.1 review)", () => {
	async function restoredTarget(): Promise<string> {
		const target = await freshDir();
		await restoreBackup({
			dataDir: target,
			migrationsDir: MIGRATIONS_DIR,
			archivePath: archive,
		});
		return target;
	}

	test("a failure mid-swap rolls the data and the WAL back", async () => {
		const target = await restoredTarget();
		// Keep a live WAL-mode connection open so a real -wal file exists: the
		// restore must move it aside with the database and put it back on
		// rollback, never pairing it with the restored database.
		const live = new Database(join(target, "devicesdk.sqlite"));
		try {
			live.exec("PRAGMA journal_mode = WAL");
			live.exec("CREATE TABLE IF NOT EXISTS restore_marker (id INTEGER)");
			live.query("INSERT INTO restore_marker (id) VALUES (1)").run();

			await expect(
				restoreBackup({
					dataDir: target,
					migrationsDir: MIGRATIONS_DIR,
					archivePath: archive,
					force: true,
					__faultAfterInstall: "devicesdk.sqlite",
				}),
			).rejects.toMatchObject({ code: "corrupt_archive" });

			expect(existsSync(join(target, "devicesdk.sqlite-wal"))).toBe(true);
			expect(
				(await readdir(target)).filter((name) => name.startsWith(".restore-")),
			).toEqual([]);
		} finally {
			live.close();
		}
		try {
			// The file behind the old connection is the original database again.
			const db = new Database(join(target, "devicesdk.sqlite"), {
				readonly: true,
			});
			try {
				const marker = db
					.query("SELECT COUNT(*) AS count FROM restore_marker")
					.get() as { count: number };
				expect(marker.count).toBe(1);
			} finally {
				db.close();
			}
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("recovery puts the pre-restore files back and removes partial installs", async () => {
		const target = await freshDir();
		const undo = join(target, ".restore-undo-crash");
		try {
			await writeFile(join(target, "devicesdk.sqlite"), "INSTALLED-NEW");
			await mkdir(join(target, "scripts"), { recursive: true });
			await writeFile(join(target, "scripts", "partial.js"), "partial");
			await mkdir(undo, { recursive: true });
			await writeFile(join(undo, "devicesdk.sqlite"), "OLD-DATABASE");
			await writeFile(
				join(undo, "journal.json"),
				JSON.stringify({
					version: 1,
					archive: "fixture",
					started_at: 0,
					targets: [
						{ rel: "devicesdk.sqlite", hadOld: true, hasNew: true },
						{ rel: "scripts", hadOld: false, hasNew: true },
					],
				}),
			);

			const lines: string[] = [];
			await recoverInterruptedRestore(
				target,
				{ undoDir: undo, id: "crash" },
				(line) => lines.push(line),
			);

			expect(await readFile(join(target, "devicesdk.sqlite"), "utf-8")).toBe(
				"OLD-DATABASE",
			);
			// hadOld=false and no undo copy: the partially installed dir is gone.
			expect(existsSync(join(target, "scripts"))).toBe(false);
			expect(existsSync(undo)).toBe(false);
			expect(lines.join("\n")).toContain("Recovered devicesdk.sqlite");
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("a pending interrupted restore is recovered before the new one", async () => {
		const target = await restoredTarget();
		try {
			const leftover = join(target, ".restore-undo-leftover");
			await mkdir(leftover, { recursive: true });
			await writeFile(
				join(leftover, "journal.json"),
				JSON.stringify({
					version: 1,
					archive: "old",
					started_at: 0,
					targets: [{ rel: "scripts", hadOld: false, hasNew: true }],
				}),
			);

			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				force: true,
			});
			expect(result.recoveredRestores).toEqual(["leftover"]);
			expect(
				(await readdir(target)).filter((name) => name.startsWith(".restore-")),
			).toEqual([]);
			expect(result.countsMatch).toBe(true);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("--dry-run does not write to DATA_DIR, not even the stale pid cleanup", async () => {
		const target = await freshDir();
		try {
			await writeFile(
				join(target, "server.pid"),
				JSON.stringify({ pid: 999_999_999, started_at: 0 }),
			);
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				dryRun: true,
			});
			expect(result.dryRun).toBe(true);
			expect(result.verified.files).toBeGreaterThan(0);
			expect(await readdir(target)).toEqual(["server.pid"]);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("--dry-run on a missing DATA_DIR creates nothing", async () => {
		const parent = await freshDir();
		const missing = join(parent, "does-not-exist");
		try {
			const result = await restoreBackup({
				dataDir: missing,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				dryRun: true,
			});
			expect(result.dryRun).toBe(true);
			expect(existsSync(missing)).toBe(false);
			expect(await readdir(parent)).toEqual([]);
		} finally {
			await rm(parent, { recursive: true, force: true });
		}
	});

	test("a target without a database skips the pre-restore snapshot", async () => {
		const target = await freshDir();
		try {
			await mkdir(join(target, "scripts"), { recursive: true });
			await writeFile(join(target, "scripts", "stale.js"), "old");
			const result = await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				force: true,
			});
			expect(result.preRestoreBackup).toBeNull();
			expect(result.countsMatch).toBe(true);
			expect(existsSync(join(target, "scripts", "stale.js"))).toBe(false);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("a restored database never inherits the previous WAL", async () => {
		const target = await restoredTarget();
		try {
			await writeFile(join(target, "devicesdk.sqlite-wal"), "stale");
			await restoreBackup({
				dataDir: target,
				migrationsDir: MIGRATIONS_DIR,
				archivePath: archive,
				force: true,
			});
			expect(existsSync(join(target, "devicesdk.sqlite-wal"))).toBe(false);
			expect(existsSync(join(target, "devicesdk.sqlite-shm"))).toBe(false);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});
});

describe("--recover", () => {
	test("rolls back the database, its WAL and the undo directory", async () => {
		const target = await freshDir();
		const undo = join(target, ".restore-undo-crash");
		try {
			await writeFile(join(target, "devicesdk.sqlite"), "INSTALLED-NEW");
			await writeFile(join(target, "devicesdk.sqlite-wal"), "NEW-WAL");
			await mkdir(undo, { recursive: true });
			await writeFile(join(undo, "devicesdk.sqlite"), "OLD-DATABASE");
			await writeFile(join(undo, "devicesdk.sqlite-wal"), "OLD-WAL");
			await writeFile(
				join(undo, "journal.json"),
				JSON.stringify({
					version: 1,
					archive: "fixture",
					started_at: 0,
					targets: [{ rel: "devicesdk.sqlite", hadOld: true, hasNew: true }],
				}),
			);

			const result = await recoverPendingRestores({ dataDir: target });
			expect(result.recovered).toEqual(["crash"]);
			expect(await readFile(join(target, "devicesdk.sqlite"), "utf-8")).toBe(
				"OLD-DATABASE",
			);
			expect(
				await readFile(join(target, "devicesdk.sqlite-wal"), "utf-8"),
			).toBe("OLD-WAL");
			expect(existsSync(undo)).toBe(false);
			expect(existsSync(join(target, ".restore.lock"))).toBe(false);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("reports nothing to recover on a clean DATA_DIR", async () => {
		const target = await freshDir();
		try {
			const result = await recoverPendingRestores({ dataDir: target });
			expect(result.recovered).toEqual([]);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});

	test("refuses while the server is running", async () => {
		const target = await freshDir();
		try {
			await writeFile(
				join(target, "server.pid"),
				JSON.stringify({ pid: process.pid, started_at: 0 }),
			);
			await expect(recoverPendingRestores({ dataDir: target })).rejects.toThrow(
				/server is still running/i,
			);
		} finally {
			await rm(target, { recursive: true, force: true });
		}
	});
});
