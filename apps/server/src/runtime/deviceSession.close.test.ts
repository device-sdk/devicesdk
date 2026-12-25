import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WS_MAX_PAYLOAD_BYTES } from "@devicesdk/core";
import type { ServerLogger } from "../foundation/logger";
import { FsBlobStore } from "../storage/fsBlobStore";
import { DeviceSession, type SessionDeps } from "./deviceSession";
import type { RuntimeSocket } from "./types";

interface CapturedWarning {
	message: string;
	context: Record<string, unknown> | undefined;
}

describe("DeviceSession close logging", () => {
	let dir: string;
	let db: Database;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "dsdk-close-"));
		db = new Database(":memory:");
		db.exec(
			`CREATE TABLE devices (
				id TEXT PRIMARY KEY,
				protocol INTEGER,
				capabilities TEXT,
				limits TEXT,
				firmware_version TEXT,
				device_type TEXT,
				last_error_message TEXT,
				last_error_kind TEXT,
				last_error_at INTEGER,
				current_version_id TEXT,
				rollback_from TEXT,
				rollback_reason TEXT,
				rollback_at INTEGER,
				sleeping_until INTEGER,
				sleep_deadline INTEGER,
				connected INTEGER,
				last_connected_at INTEGER
			)`,
		);
	});

	afterAll(() => {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	});

	function makeSession(warnings: CapturedWarning[]): DeviceSession {
		const logger = {
			debug() {},
			info() {},
			warn(message: string, context?: Record<string, unknown>) {
				warnings.push({ message, context });
			},
			error() {},
		} as unknown as ServerLogger;
		const deps: SessionDeps = {
			db,
			scripts: new FsBlobStore(join(dir, "scripts")),
			logger,
			makeBridge: () => async () => {
				throw new Error("bridge not used");
			},
		};
		return new DeviceSession("proj", "dev", deps);
	}

	function attachSocket(session: DeviceSession): RuntimeSocket {
		const ws: RuntimeSocket = { send() {}, close() {} };
		(session as unknown as { deviceWs: RuntimeSocket | null }).deviceWs = ws;
		return ws;
	}

	test("logs code and limit for Bun's oversized-message close without frame data", () => {
		const warnings: CapturedWarning[] = [];
		const session = makeSession(warnings);
		const ws = attachSocket(session);

		session.handleDeviceClose(ws, 1006, "Received too big message");

		expect(warnings).toEqual([
			{
				message: "Device WebSocket frame exceeded the payload limit",
				context: {
					deviceId: "dev",
					code: 1006,
					limit: WS_MAX_PAYLOAD_BYTES,
				},
			},
		]);
	});

	test("does not warn for normal closes", () => {
		const warnings: CapturedWarning[] = [];
		const normal = makeSession(warnings);
		normal.handleDeviceClose(attachSocket(normal), 1000, "test done");

		const other = makeSession(warnings);
		other.handleDeviceClose(attachSocket(other), 1006, "other abnormal close");

		expect(warnings).toEqual([]);
	});
});
