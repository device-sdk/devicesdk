import { afterEach, describe, expect, test } from "bun:test";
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
import { verifyBackupArchive } from "@devicesdk/core/backup";
import { DailyBackups, lastSlot } from "../../src/backup/daily";
import { parseDailyBackupConfig } from "../../src/backup/dailyConfig";
import {
	backupPath,
	backupServiceFor,
	expiredDailyBackups,
} from "../../src/backup/service";
import { createLogger } from "../../src/foundation/logger";
import { TestServer } from "../harness";

const PASSPHRASE = "correct horse battery";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Enough of the S3 API for the copies: PUT, HEAD, LIST, DELETE. */
class FakeS3 {
	objects = new Map<string, Uint8Array>();
	failing = false;
	private server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			if (this.failing) {
				return new Response("<Error><Code>SlowDown</Code></Error>", {
					status: 503,
				});
			}
			const url = new URL(request.url);
			const key = decodeURIComponent(url.pathname).replace(/^\/bucket\/?/, "");
			if (!key) {
				const prefix = url.searchParams.get("prefix") ?? "";
				const items = [...this.objects.keys()]
					.filter((name) => name.startsWith(prefix))
					.map((name) => `<Contents><Key>${name}</Key></Contents>`);
				return new Response(
					`<?xml version="1.0"?><ListBucketResult><Name>bucket</Name>${items.join("")}</ListBucketResult>`,
				);
			}
			if (request.method === "PUT") {
				this.objects.set(key, await request.bytes());
			} else if (request.method === "DELETE") {
				this.objects.delete(key);
				return new Response(null, { status: 204 });
			}
			const body = this.objects.get(key);
			return body
				? new Response(request.method === "HEAD" ? null : body, {
						headers: { "Content-Length": String(body.byteLength) },
					})
				: new Response(null, { status: 404 });
		},
	});
	env = {
		BACKUP_PASSPHRASE: PASSPHRASE,
		BACKUP_S3_BUCKET: "bucket",
		BACKUP_S3_ENDPOINT: `http://127.0.0.1:${this.server.port}`,
		BACKUP_S3_ACCESS_KEY_ID: "id",
		BACKUP_S3_SECRET_ACCESS_KEY: "secret",
		BACKUP_S3_PREFIX: "/home/",
	};
	stop(): void {
		this.server.stop(true);
	}
}

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function rig(env: Record<string, string> = {}) {
	const srv = await TestServer.start(env);
	cleanups.push(() => srv.stop());
	const { config } = srv.services;
	const alerts: string[] = [];
	const create = () =>
		new DailyBackups({
			service: backupServiceFor(config, srv.db),
			config: config.dailyBackup,
			alerts: { backupFailed: (message) => alerts.push(message) },
			logger: createLogger(config),
		});
	return { srv, config, alerts, create, daily: create() };
}

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "dsdk-daily-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

const archives = async (dir: string) =>
	(await readdir(dir)).filter((name) => name.endsWith(".tar.gz"));

describe("daily backup", () => {
	test("creates one a day, after the configured hour, and survives a restart", async () => {
		const { daily, create, config } = await rig({ BACKUP_HOUR: "3" });
		const day = lastSlot(Date.now(), 3) - 5 * DAY;
		await daily.check(day + HOUR);
		expect(await archives(config.backupsDir)).toHaveLength(1);
		await daily.check(day + 20 * HOUR);
		await create().check(day + 23 * HOUR);
		expect(await archives(config.backupsDir)).toHaveLength(1);
		await create().check(day + 24 * HOUR + 60_000);
		expect(await archives(config.backupsDir)).toHaveLength(2);
	});

	test("is encrypted with a passphrase that only the server's user can read", async () => {
		const { daily, config } = await rig();
		// With signing keys an archive must be encrypted.
		await writeFile(join(config.dataDir, ".ota-signing-key"), "private");
		await daily.run();
		const file = join(config.dataDir, ".backup-passphrase");
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		const passphrase = (await readFile(file, "utf-8")).trim();
		const { last_backup_id, own_passphrase, error } = await daily.status();
		expect({ own_passphrase, error }).toEqual({
			own_passphrase: false,
			error: null,
		});
		const path = join(config.backupsDir, `${last_backup_id}.tar.gz`);
		const verified = await verifyBackupArchive({ path, passphrase });
		expect(verified.encrypted).toBe(true);
		// The next one uses the same passphrase.
		await daily.run({ now: Date.now() + DAY });
		expect((await readFile(file, "utf-8")).trim()).toBe(passphrase);
	});

	test("keeps the last days, and by hand replaces only the same day", async () => {
		const copyDir = await tempDir();
		const { daily, config } = await rig({
			BACKUP_KEEP_DAILY: "2",
			BACKUP_COPY_DIR: copyDir,
			BACKUP_PASSPHRASE: PASSPHRASE,
		});
		const noon = Date.UTC(2026, 11, 20, 12);
		await writeFile(join(copyDir, "holiday.tar.gz"), "not ours");
		for (const at of [0, DAY, 2 * DAY, 2 * DAY + 1000, 2 * DAY + 2000]) {
			await daily.run({ now: noon + at });
		}
		const kept = (await archives(config.backupsDir)).sort();
		expect(kept.map((name) => name.slice(0, 22))).toEqual([
			"daily-20261221T120000Z",
			"daily-20261222T120002Z",
		]);
		expect((await archives(copyDir)).sort()).toEqual([
			...kept,
			"holiday.tar.gz",
		]);
		expect(await readFile(join(copyDir, kept[1]))).toEqual(
			await readFile(join(config.backupsDir, kept[1])),
		);
	});

	test("does not create a missing folder, alerts once and tries again", async () => {
		const copyDir = join(await tempDir(), "usb");
		const { daily, alerts, config } = await rig({
			BACKUP_COPY_DIR: copyDir,
			BACKUP_PASSPHRASE: PASSPHRASE,
		});
		const start = lastSlot(Date.now(), 3) + 60_000;
		await daily.check(start);
		expect((await daily.status()).copies[0]).toMatchObject({
			target: "folder",
			backup_id: null,
			error: expect.stringContaining("is not a folder"),
		});
		await daily.check(start + 10 * 60_000);
		await daily.check(start + 2 * HOUR);
		expect(alerts).toHaveLength(1);
		expect(alerts[0]).toContain("the copy to folder failed");

		await mkdir(copyDir);
		await daily.check(start + 4 * HOUR);
		// The same archive arrived: no second backup was created for it.
		expect(await archives(config.backupsDir)).toEqual(await archives(copyDir));
		expect((await daily.status()).copies[0].error).toBeNull();
	});

	test("copies to S3, deletes the old days there and reports a failure", async () => {
		const s3 = new FakeS3();
		cleanups.push(() => s3.stop());
		const { daily, alerts, config } = await rig({
			...s3.env,
			BACKUP_KEEP_DAILY: "1",
		});
		await daily.run({ now: Date.now() - DAY });
		await daily.run();
		const { last_backup_id, copies } = await daily.status();
		expect(copies).toMatchObject([{ target: "s3", error: null }]);
		expect([...s3.objects.keys()]).toEqual([`home/${last_backup_id}.tar.gz`]);
		expect(
			Buffer.from([...s3.objects.values()][0]).equals(
				await readFile(join(config.backupsDir, `${last_backup_id}.tar.gz`)),
			),
		).toBe(true);

		s3.failing = true;
		await daily.run({ now: Date.now() + DAY });
		expect((await daily.status()).copies[0].error).toBe("HTTP 503 SlowDown");
		expect(alerts).toHaveLength(1);
		expect(alerts[0]).not.toContain("secret");
	}, 30_000);

	test("a failed backup alerts, and again only after a day", async () => {
		const { daily, alerts, srv } = await rig();
		const query = srv.db.query.bind(srv.db);
		srv.db.query = ((sql: string) => {
			if (sql.startsWith("VACUUM")) throw new Error("disk is full");
			return query(sql);
		}) as typeof srv.db.query;
		const start = lastSlot(Date.now(), 3) + 60_000;
		for (const hours of [0, 2, 4]) await daily.check(start + hours * HOUR);
		expect(alerts).toEqual(["the backup failed: disk is full"]);
		await daily.check(start + 25 * HOUR);
		expect(alerts).toHaveLength(2);
		srv.db.query = query;
		await daily.check(start + 27 * HOUR);
		expect(await daily.status()).toMatchObject({ error: null });
	});

	test("REST and MCP run it, only for an admin", async () => {
		const { srv } = await rig();
		const owner = await srv.register({ email: "daily@example.com" });
		const reader = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { description: "reader", scopes: ["read"] },
		});
		const { token } = (reader.body as { result: { token: string } }).result;
		expect((await srv.post("/v1/admin/backup/daily", { token })).status).toBe(
			403,
		);

		const ran = await srv.post("/v1/admin/backup/daily", {
			token: owner.token,
		});
		expect(ran.status).toBe(200);
		const mcp = await srv.post("/mcp", {
			token: owner.token,
			headers: { accept: "application/json, text/event-stream" },
			body: {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "devicesdk_backup_run", arguments: {} },
			},
		});
		expect(JSON.stringify(mcp.body)).toContain('"last_backup_id":"daily-');
		const listed = await srv.get("/v1/admin/backups", { token: owner.token });
		expect(listed.body).toMatchObject({
			result: {
				count: 1,
				daily: { enabled: true, running: false, copies: [] },
			},
		});
	});
});

test("expiredDailyBackups ignores other archives and keeps everything with 0", () => {
	const id = (stamp: string) => `daily-${stamp}Z-0123456789ab`;
	const ids = [
		id("20261220T030000"),
		id("20261221T030000"),
		id("20261221T090000"),
		"backup-20261201T030000Z-0123456789ab",
		"daily-notes",
	];
	expect(expiredDailyBackups(ids, 0)).toEqual([]);
	expect(expiredDailyBackups(ids, 5)).toEqual([id("20261221T030000")]);
	expect(expiredDailyBackups(ids, 1)).toEqual([
		id("20261221T030000"),
		id("20261220T030000"),
	]);
	expect(() => backupPath({} as never, "daily-../../x")).toThrow();
});

test("the configuration refuses what would only fail at night", () => {
	const parse = (env: Record<string, string>) => () =>
		parseDailyBackupConfig(env);
	expect(parse({})()).toMatchObject({ enabled: true, hour: 3, keep: 7 });
	expect(parse({ BACKUP_DAILY: "false" })().enabled).toBe(false);
	expect(parse({ BACKUP_HOUR: "24" })).toThrow("BACKUP_HOUR");
	expect(parse({ BACKUP_PASSPHRASE: "short" })).toThrow("12 characters");
	expect(parse({ BACKUP_COPY_DIR: "/mnt/usb" })).toThrow("BACKUP_PASSPHRASE");
	expect(
		parse({ BACKUP_S3_BUCKET: "b", BACKUP_PASSPHRASE: PASSPHRASE }),
	).toThrow("BACKUP_S3_ACCESS_KEY_ID");
});
