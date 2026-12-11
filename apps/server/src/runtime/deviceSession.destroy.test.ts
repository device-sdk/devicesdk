import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServerLogger } from "../foundation/logger";
import { FsBlobStore } from "../storage/fsBlobStore";
import { DeviceSession, type SessionDeps } from "./deviceSession";
import type { DeviceMeta, RuntimeSocket } from "./types";

describe("DeviceSession destroy", () => {
	let dir: string;
	let db: Database;
	let deps: SessionDeps;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "dsdk-destroy-"));
		db = new Database(":memory:");
		db.exec(
			"CREATE TABLE devices (id TEXT PRIMARY KEY, connected INTEGER, last_connected_at INTEGER)",
		);
		db.exec(
			"CREATE TABLE device_kv (device_id TEXT, key TEXT, value TEXT, updated_at INTEGER, PRIMARY KEY (device_id, key))",
		);
		deps = {
			db,
			scripts: new FsBlobStore(join(dir, "scripts")),
			logger: new ServerLogger({
				logFile: join(dir, "server.log"),
				mirrorToConsole: false,
			}),
			makeBridge: () => async () => {
				throw new Error("bridge not used");
			},
			usageTickMs: 5,
		};
	});

	afterAll(async () => {
		await deps.logger.close();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	});

	test("destroy clears the connected_seconds interval", () => {
		const session = new DeviceSession("proj", "dev", deps);
		const ws: RuntimeSocket = { send() {}, close() {} };
		const meta: DeviceMeta = {
			userId: "user",
			projectId: "proj",
			deviceId: "dev",
			projectSlug: "ps",
			deviceSlug: "ds",
			versionId: "v1",
			entrypointName: "Entry",
		};

		session.handleDeviceOpen(ws, meta);
		expect(
			(session as unknown as { usageTick: unknown }).usageTick,
		).not.toBeNull();

		session.destroy();
		expect((session as unknown as { usageTick: unknown }).usageTick).toBeNull();
		expect((session as unknown as { disposed: boolean }).disposed).toBe(true);
	});
});
