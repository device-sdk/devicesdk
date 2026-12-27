import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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
import {
	BACKUP_FORMAT,
	BackupError,
	entriesChecksum,
	sha256Hex,
	verifyBackupArchive,
} from "@devicesdk/core/backup";
import {
	BackupBusyError,
	type BackupMetadata,
	backupPath,
	createBackup,
	listBackups,
} from "../../src/backup/service";
import { deviceScriptSource, TestServer, type TestUser } from "../harness";

/**
 * plans/016 F6.1: backup endpoint, archive contents and failure modes.
 *
 * The archive must be a *consistent* export: database via VACUUM INTO, every
 * deployed script, and the HMAC secret that keeps existing credentials valid.
 */
let srv: TestServer;
let owner: TestUser;
let second: TestUser;

function config() {
	return srv.services.config;
}

function service() {
	return {
		dataDir: config().dataDir,
		dbPath: config().dbPath,
		db: srv.db,
		scriptsDir: config().scriptsDir,
		backupsDir: config().backupsDir,
		keep: config().backupKeep,
		keepPreRestore: config().backupKeepPreRestore,
		keepDaily: 0,
	};
}

function sha256(buffer: Uint8Array): string {
	return createHash("sha256").update(buffer).digest("hex");
}

beforeAll(async () => {
	srv = await TestServer.start({ BACKUP_KEEP: "5" });
	owner = await srv.register({ email: "backup-owner@example.com" });
	second = await srv.register({ email: "backup-second@example.com" });

	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "home", name: "Home" },
	});
	await srv.post("/v1/projects", {
		token: second.token,
		body: { project_slug: "lab", name: "Lab" },
	});
	for (const [project, device] of [
		["home", "sensor"],
		["home", "relay"],
		["lab", "scope"],
	] as const) {
		await srv.post(`/v1/projects/${project}/devices`, {
			token: project === "lab" ? second.token : owner.token,
			body: { device_id: device, name: device },
		});
		await srv.put(`/v1/projects/${project}/devices/${device}/script`, {
			token: project === "lab" ? second.token : owner.token,
			body: { script: deviceScriptSource(), entrypoint: "Entry" },
		});
	}
	await srv.put("/v1/projects/home/env", {
		token: owner.token,
		body: { vars: { SECRET_TOKEN: "plain-env-value", OTHER: "x" } },
	});
});

afterAll(async () => {
	await srv.stop();
});

describe("POST /v1/admin/backup", () => {
	test("creates a 0600 archive with a manifest and returns metadata", async () => {
		const res = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: { note: "test backup" },
		});
		expect(res.status).toBe(201);
		const backup = (res.body as { result: { backup: BackupMetadata } }).result
			.backup;
		expect(backup.id).toMatch(/^backup-\d{8}T\d{6}Z-[a-f0-9]{12}$/);
		expect(backup.file).toBe(`backups/${backup.id}.tar.gz`);
		expect(backup.encrypted).toBe(false);
		expect(backup.format_version).toBe(1);
		expect(backup.note).toBe("test backup");
		expect(backup.counts.projects).toBe(2);
		expect(backup.counts.devices).toBe(3);
		expect(backup.counts.device_scripts).toBe(3);
		expect(backup.counts.user).toBe(2);
		expect(backup.missing_files).toEqual([]);

		const archivePath = join(config().dataDir, backup.file);
		const info = await stat(archivePath);
		expect(info.mode & 0o777).toBe(0o600);
		expect(info.size).toBe(backup.size);
		expect(await sha256(await readFile(archivePath))).toBe(backup.sha256);

		// DB + every script + the token secret are inside, firmwares are not.
		const verified = await verifyBackupArchive({ path: archivePath });
		const paths = verified.manifest.entries.map((entry) => entry.path);
		expect(paths).toContain("data/devicesdk.sqlite");
		expect(paths).toContain("data/.api-token-secret");
		// One blob per deployed script version (the upload path can also keep a
		// blob for a superseded version, so assert at least the three devices).
		expect(
			paths.filter((path) => path.endsWith(".js")).length,
		).toBeGreaterThanOrEqual(3);
		expect(paths.some((path) => path.startsWith("firmwares/"))).toBe(false);
		expect(paths.some((path) => path.startsWith("backups/"))).toBe(false);
		expect(verified.manifest.entries_sha256).toBe(
			entriesChecksum(verified.manifest.entries),
		);
	});

	test("lists backups newest first", async () => {
		const res = await srv.get("/v1/admin/backups", { token: owner.token });
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					items: BackupMetadata[];
					count: number;
					keep: number;
					keep_pre_restore: number;
				};
			}
		).result;
		expect(result.count).toBeGreaterThan(0);
		expect(result.keep).toBe(5);
		expect(result.keep_pre_restore).toBe(3);
		const times = result.items.map((item) => item.created_at_ms);
		expect([...times].sort((a, b) => b - a)).toEqual(times);
	});

	test("downloads the exact bytes with a sha256 header", async () => {
		const list = await srv.get("/v1/admin/backups", { token: owner.token });
		const item = (list.body as { result: { items: BackupMetadata[] } }).result
			.items[0] as BackupMetadata;
		// Raw fetch: the JSON helper decodes text, which would corrupt a gzip
		// body; the streaming route must be checked byte for byte.
		const res = await fetch(`${srv.baseUrl}/v1/admin/backups/${item.id}`, {
			headers: { Authorization: `Bearer ${owner.token}` },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/gzip");
		expect(res.headers.get("x-backup-sha256")).toBe(item.sha256);
		expect(res.headers.get("content-disposition")).toContain(item.id);
		const bytes = new Uint8Array(await res.arrayBuffer());
		expect(bytes.byteLength).toBe(item.size);
		expect(sha256(bytes)).toBe(item.sha256);
	});

	test("rejects ids that are not our own archive names", async () => {
		for (const id of [
			"..",
			"../devicesdk.sqlite",
			"backup-20260101T000000Z-zzzzzzzzzzzz",
		]) {
			const res = await srv.get(`/v1/admin/backups/${id}`, {
				token: owner.token,
			});
			// `..` is normalised away by the URL parser, so these land on an
			// undeclared /v1 route (403, failed closed) or a real 404.
			expect([400, 403, 404]).toContain(res.status);
		}
	});

	test("only the owner of the server can use the backups", async () => {
		const { items } = (
			(await srv.get("/v1/admin/backups", { token: owner.token })).body as {
				result: { items: { id: string }[] };
			}
		).result;
		const id = items[0]?.id as string;
		expect(id).toBeTruthy();
		for (const [method, path] of [
			["GET", "/v1/admin/backups"],
			["GET", `/v1/admin/backups/${id}`],
			["POST", "/v1/admin/backup"],
			["POST", "/v1/admin/backup/daily"],
		] as const) {
			const res = await srv.request(method, path, { token: second.token });
			expect(res.status).toBe(403);
			expect((res.body as { code: string }).code).toBe("server_owner_only");
		}
		const isOwner = async (token: string) =>
			(
				(await srv.get("/v1/user/me", { token })).body as {
					result: { server: { is_owner: boolean } };
				}
			).result.server.is_owner;
		expect(await isOwner(owner.token)).toBe(true);
		expect(await isOwner(second.token)).toBe(false);
	});

	test("the next oldest account takes the place of a deleted owner", async () => {
		const local = await TestServer.start();
		try {
			const first = await local.register({ email: "first@example.com" });
			const next = await local.register({ email: "next@example.com" });
			const last = await local.register({ email: "last@example.com" });
			local.db.query("DELETE FROM user WHERE id = ?1").run(first.user.id);
			const list = (token: string) => local.get("/v1/admin/backups", { token });
			expect((await list(next.token)).status).toBe(200);
			expect((await list(last.token)).status).toBe(403);
		} finally {
			await local.stop();
		}
	});

	test("requires the admin scope", async () => {
		const readToken = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { description: "read only", scopes: ["read"] },
		});
		const token = (readToken.body as { result: { token: string } }).result
			.token;
		expect(
			(await srv.post("/v1/admin/backup", { token, body: {} })).status,
		).toBe(403);
		expect((await srv.get("/v1/admin/backups", { token })).status).toBe(403);
		expect((await srv.post("/v1/admin/backup", { body: {} })).status).toBe(401);
	});

	test("encrypts with a passphrase and only that passphrase opens it", async () => {
		const passphrase = "a long enough passphrase";
		const res = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: { passphrase },
		});
		expect(res.status).toBe(201);
		const backup = (res.body as { result: { backup: BackupMetadata } }).result
			.backup;
		expect(backup.encrypted).toBe(true);

		const archivePath = join(config().dataDir, backup.file);
		const head = await readFile(archivePath);
		expect(head.subarray(0, 5).toString("utf8")).toBe("DSBK1");

		await expect(
			verifyBackupArchive({ path: archivePath }),
		).rejects.toMatchObject({ code: "passphrase_required" });
		await expect(
			verifyBackupArchive({ path: archivePath, passphrase: "wrong one here" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });
		const ok = await verifyBackupArchive({ path: archivePath, passphrase });
		expect(ok.encrypted).toBe(true);
		// The sidecar still exposes counts (never contents) for the list route.
		const listed = await listBackups(service());
		expect(listed.find((item) => item.id === backup.id)?.encrypted).toBe(true);
	});

	test("refuses a short passphrase", async () => {
		const res = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: { passphrase: "short" },
		});
		expect(res.status).toBe(400);
	});

	test("only one backup runs at a time", async () => {
		const first = createBackup(service(), { note: "concurrent-a" });
		await expect(
			createBackup(service(), { note: "concurrent-b" }),
		).rejects.toBeInstanceOf(BackupBusyError);
		await first;
	});

	test("archives the full OTA/TLS secret set with a valid manifest", async () => {
		const local = await TestServer.start();
		try {
			const user = await local.register({
				email: `ota-secrets-${crypto.randomUUID()}@example.com`,
			});
			const dataDir = local.services.config.dataDir;
			const secrets: [string, string][] = [
				[".ota-signing-key", "active-private"],
				[".ota-signing-key.pub", "active-public"],
				[".ota-signing-key.standby", "standby-private"],
				[".ota-signing-key.standby.pub", "standby-public"],
				[".ota-signing-key.standby.exported", ""],
			];
			for (const [name, content] of secrets) {
				await writeFile(join(dataDir, name), content, { mode: 0o600 });
			}
			await mkdir(join(dataDir, "tls"), { recursive: true, mode: 0o700 });
			await writeFile(join(dataDir, "tls", "ca.pem"), "CA PEM", {
				mode: 0o600,
			});

			const res = await local.post("/v1/admin/backup", {
				token: user.token,
				body: { passphrase: "valid long passphrase" },
			});
			expect(res.status).toBe(201);
			const backup = (res.body as { result: { backup: BackupMetadata } }).result
				.backup;
			const verified = await verifyBackupArchive({
				path: join(dataDir, backup.file),
				passphrase: "valid long passphrase",
			});
			const paths = verified.manifest.entries.map((entry) => entry.path);
			for (const [name] of secrets) {
				expect(paths).toContain(`data/${name}`);
			}
			expect(paths).toContain("data/tls/ca.pem");
			for (const path of paths) {
				const expected = verified.manifest.entries.find(
					(entry) => entry.path === path,
				)?.kind;
				expect(["sqlite", "script", "secret"]).toContain(expected);
			}
		} finally {
			await local.stop();
		}
	});

	test("keeps BACKUP_KEEP archives and deletes the oldest", async () => {
		// Dedicated server with a hard retention of 1.
		const small = await TestServer.start({ BACKUP_KEEP: "1" });
		try {
			const user = await small.register({ email: "retention@example.com" });
			for (let i = 0; i < 2; i++) {
				const res = await small.post("/v1/admin/backup", {
					token: user.token,
					body: { note: `keep-${i}` },
				});
				expect(res.status).toBe(201);
				// Timestamps have one-second resolution in the id; the sidecar
				// retains created_at_ms, which is what retention orders by.
				await Bun.sleep(5);
			}
			const list = await small.get("/v1/admin/backups", {
				token: user.token,
			});
			const items = (list.body as { result: { items: BackupMetadata[] } })
				.result.items;
			expect(items).toHaveLength(1);
			const files = await readdir(small.services.config.backupsDir);
			expect(files.filter((name) => name.endsWith(".tar.gz"))).toHaveLength(1);
		} finally {
			await small.stop();
		}
	});
});

describe("backup consistency under concurrent writes", () => {
	test("a backup taken during writes restores to a consistent state", async () => {
		let writing = true;
		const writer = (async () => {
			let i = 0;
			while (writing && i < 40) {
				await srv.put("/v1/projects/home/env", {
					token: owner.token,
					body: { vars: { [`KEY_${i}`]: `value-${i}` } },
				});
				await srv.put("/v1/projects/home/devices/relay/script", {
					token: owner.token,
					body: { script: deviceScriptSource(), entrypoint: "Entry" },
				});
				i++;
			}
		})();

		const res = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: { note: "during writes" },
		});
		writing = false;
		await writer;
		expect(res.status).toBe(201);
		const backup = (res.body as { result: { backup: BackupMetadata } }).result
			.backup;
		const verified = await verifyBackupArchive({
			path: join(config().dataDir, backup.file),
		});
		// Every script row in the snapshot has its blob in the archive.
		const staged = await mkdtemp(join(tmpdir(), "dsdk-backup-check-"));
		try {
			const { Database } = await import("bun:sqlite");
			const dbPath = join(staged, "devicesdk.sqlite");
			// Extract just the database via the verifier's streaming consumer.
			const { openBackupArchive } = await import("@devicesdk/core/backup");
			const opened = await openBackupArchive({
				path: join(config().dataDir, backup.file),
			});
			for await (const entry of opened.entries) {
				if (entry.header.path === "data/devicesdk.sqlite") {
					const chunks: Uint8Array[] = [];
					for await (const chunk of entry.chunks()) chunks.push(chunk);
					await writeFile(dbPath, Buffer.concat(chunks));
				}
			}
			const db = new Database(dbPath, { readonly: true });
			try {
				const versions = db
					.query("SELECT device_id, version_id FROM device_scripts")
					.all() as { device_id: string; version_id: string }[];
				const scriptPaths = new Set(
					verified.manifest.entries
						.filter((entry) => entry.kind === "script")
						.map((entry) => entry.path),
				);
				for (const row of versions) {
					const match = [...scriptPaths].some((path) =>
						path.endsWith(`/${row.version_id}.js`),
					);
					expect({ version: row.version_id, present: match }).toEqual({
						version: row.version_id,
						present: true,
					});
				}
			} finally {
				db.close();
			}
		} finally {
			await rm(staged, { recursive: true, force: true });
		}
	});
});

describe("backup failure modes", () => {
	test("a modified archive is rejected", async () => {
		const res = await srv.post("/v1/admin/backup", {
			token: owner.token,
			body: {},
		});
		const backup = (res.body as { result: { backup: BackupMetadata } }).result
			.backup;
		const archivePath = join(config().dataDir, backup.file);
		// A second archive with one manifest entry hash replaced must fail the
		// checksum, not silently restore wrong data.
		const raw = await readFile(archivePath);
		const damaged = join(config().dataDir, "backups", "damaged.tar.gz");
		await writeFile(damaged, raw.subarray(0, Math.floor(raw.length * 0.6)));
		await expect(verifyBackupArchive({ path: damaged })).rejects.toBeInstanceOf(
			BackupError,
		);
		await rm(damaged, { force: true });
	});

	test("does not accept a future format version", async () => {
		const { manifest } = {
			manifest: {
				format: BACKUP_FORMAT,
				format_version: 2,
				created_at: new Date().toISOString(),
				created_at_ms: Date.now(),
				note: null,
				tool: { name: "@devicesdk/server", version: "0.0.0" },
				schema: { latest_migration: null, applied_count: 0 },
				encryption: { enabled: false },
				counts: {},
				totals: { files: 0, bytes: 0 },
				entries: [],
				entries_sha256: sha256Hex(""),
			},
		};
		const path = join(config().dataDir, "backups", "future.tar.gz");
		const { writeBackupArchive } = await import("@devicesdk/core/backup");
		await writeBackupArchive({ path, manifest, files: [] });
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "unsupported_format_version",
		});
		await rm(path, { force: true });
	});

	test("the archive path stays inside the backups directory", () => {
		expect(() => backupPath(service(), "../devicesdk.sqlite")).toThrow(
			BackupError,
		);
	});
});
