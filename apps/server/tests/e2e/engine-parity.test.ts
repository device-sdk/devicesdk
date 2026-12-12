import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	createWorker,
	loadEntrypoint,
	MAX_CALL_DEPTH,
} from "../../../../packages/core/src/engine/index.ts";
import { createHarness } from "../../../../packages/core/src/harness/harness.ts";
import { loadUserWorker } from "../../src/runtime/scriptHost.ts";
import { type DeviceSim, TestServer, type WatcherSim } from "../harness.ts";

/**
 * Spike-only parity check: the SAME device script and scenario run against
 * (a) the production server runtime (DeviceSession over a real WebSocket and
 * bun:sqlite) and (b) the shared DeviceEngine through the harness. The point is
 * to measure how close the two implementations already are, not to assert a
 * new production contract.
 */

const SCRIPT = `
export class ParityEntry {
	constructor(ctx, env) { this.env = env; }
	get crons() { return { tick: "*/5 * * * *" }; }
	async onDeviceConnect() {
		const mode = await this.env.VARS.get("MODE");
		console.log("boot", mode);
		await this.env.DEVICE.setGpioState(99, "high");
		const boots = (await this.env.DEVICE.kv.get("boots")) ?? 0;
		await this.env.DEVICE.kv.put("boots", boots + 1);
	}
	async onMessage(message) {
		if (message.type === "temperature_result") {
			const r = await this.env.DEVICE.getTemperature();
			console.log("temp", r.payload.celsius);
			await this.env.DEVICE.emitState("temp", r.payload.celsius);
			await this.env.DEVICE.kv.put("last_temp", r.payload.celsius);
		}
	}
	async onCron(name) {
		console.log("cron", name);
		await this.env.DEVICE.i2cRead(0, "0x76", 2);
	}
	async ping() { return "pong"; }
}
`;

function replyFor(command: Record<string, unknown>): {
	type: string;
	payload: Record<string, unknown>;
} {
	switch (command.type) {
		case "get_temperature":
			return { type: "temperature_result", payload: { celsius: 21.5 } };
		case "i2c_read":
			return { type: "i2c_read_result", payload: { data: ["0x00", "0x00"] } };
		default:
			return { type: "command_ack", payload: { command_type: command.type } };
	}
}

/** Pumps device commands, records them and answers like firmware. */
function pumpCommands(device: DeviceSim): {
	commands: Record<string, unknown>[];
	stop: () => void;
} {
	const commands: Record<string, unknown>[] = [];
	let stopped = false;
	void (async () => {
		while (!stopped && !device.closed) {
			let command: Record<string, unknown>;
			try {
				command = await device.nextCommand(30_000);
			} catch {
				return;
			}
			commands.push(command);
			const reply = replyFor(command);
			device.respond(String(command.id), reply.type, reply.payload);
		}
	})();
	return {
		commands,
		stop: () => {
			stopped = true;
		},
	};
}

function normalizeLogs(messages: string[]): string[] {
	return messages.slice().sort();
}

describe("device engine parity with the production server runtime", () => {
	let srv: TestServer;

	beforeAll(async () => {
		srv = await TestServer.start();
	});
	afterAll(() => srv.stop());

	test("connect, message, KV, state, commands and cron definitions match", async () => {
		const s = await srv.scaffold({ projectSlug: "parity", deviceSlug: "dev" });
		await srv.put("/v1/projects/parity/env", {
			token: s.auth.token,
			body: { vars: { MODE: "test" } },
		});
		const upload = await srv.put("/v1/projects/parity/devices/dev/script", {
			token: s.auth.token,
			body: { script: SCRIPT, entrypoint: "ParityEntry" },
		});
		expect([200, 201]).toContain(upload.status);

		const watcher: WatcherSim = await srv.connectWatcher(
			s.auth.token,
			"parity",
			"dev",
		);
		const device = await srv.connectDevice(s.auth.token, "parity", "dev");
		const serverCommands = pumpCommands(device);
		device.sendConnected();
		await Bun.sleep(400);

		const bundleDir = mkdtempSync(join(tmpdir(), "engine-parity-bundle-"));
		const bundlePath = join(bundleDir, "bundle.js");
		writeFileSync(bundlePath, SCRIPT);
		const h = await createHarness({
			bundle: pathToFileURL(bundlePath).href,
			className: "ParityEntry",
			name: "dev",
			vars: { MODE: "test" },
			now: Date.UTC(2026, 0, 1, 0, 0, 0),
		});
		await h.connect();

		// Unsolicited message triggers onMessage -> getTemperature -> log/state/kv.
		device.send({ type: "temperature_result", payload: { celsius: 21.5 } });
		await h.message({ type: "temperature_result", payload: { celsius: 21.5 } });
		await Bun.sleep(500);

		await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				typeof e.data === "object" &&
				JSON.stringify(e.data).includes("temp"),
			5000,
		);

		const serverLogs = (
			srv.db
				.query(
					"SELECT message FROM device_logs WHERE device_id = ?1 ORDER BY created_at",
				)
				.all(s.deviceId) as { message: string }[]
		).map((row) => row.message);
		const harnessLogs = h.logs.map((l) => l.message);
		expect(normalizeLogs(harnessLogs)).toEqual(normalizeLogs(serverLogs));

		const serverKv = srv.db
			.query("SELECT key, value FROM device_kv WHERE device_id = ?1")
			.all(s.deviceId) as { key: string; value: string }[];
		const userKv = Object.fromEntries(
			serverKv
				.filter((row) => !row.key.startsWith("__internal:"))
				.map((row) => [row.key, JSON.parse(row.value)]),
		);
		expect(h.kv).toEqual(userKv);

		const stateEvent = watcher.events.find(
			(e) =>
				e.event === "state" &&
				(e.data as { entity_id?: string })?.entity_id === "temp",
		);
		expect((stateEvent?.data as { value?: unknown })?.value).toBe(21.5);
		expect(h.lastState.temp).toBe(21.5);

		const serverTypes = serverCommands.commands
			.filter((c) => c.id !== undefined)
			.map((c) => ({ type: c.type, payload: c.payload }));
		const harnessTypes = h.commands.map((c) => ({
			type: c.type,
			payload: c.payload,
		}));
		expect(harnessTypes).toEqual(serverTypes);

		// Cron definitions: compare the persisted schedule's expressions.
		const cronRow = srv.db
			.query("SELECT value FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.get(s.deviceId, "__internal:cron_schedules") as {
			value: string;
		} | null;
		const storedCrons = JSON.parse(cronRow?.value ?? "{}") as Record<
			string,
			{ cron: string; nextFireAt: number }
		>;
		const serverCrons = Object.fromEntries(
			Object.entries(storedCrons).map(([name, entry]) => [
				name,
				{ cron: entry.cron },
			]),
		);
		const harnessCrons = Object.fromEntries(
			Object.entries(h.crons).map(([name, cron]) => [name, { cron }]),
		);
		expect(harnessCrons).toEqual(serverCrons);

		serverCommands.stop();
		await device.close();
		rmSync(bundleDir, { recursive: true, force: true });
	});

	test("DIVERGENCE: server scriptHost does not thread RPC depth, engine does", async () => {
		const source = `
export class Cycle {
	constructor(ctx, env) { this.env = env; }
	async go(n) { return await this.env.DEVICES.self.go(n - 1); }
}
`;
		const dir = mkdtempSync(join(tmpdir(), "engine-parity-"));
		const scriptPath = join(dir, "bundle.js");
		writeFileSync(scriptPath, source);
		try {
			// Server path: loadUserWorker + a bridge that mimics devicesBridge.
			const serverDepths: number[] = [];
			let serverWorker: Awaited<ReturnType<typeof loadUserWorker>>;
			const serverBridge = async (
				_slug: string,
				method: string,
				args: unknown[],
				depth: number,
			): Promise<unknown> => {
				serverDepths.push(depth);
				if (serverDepths.length > 6) throw new Error("server loop stopped");
				return serverWorker.callMethod(method, args, depth + 1);
			};
			serverWorker = await loadUserWorker({
				scriptPath,
				entrypointName: "Cycle",
				sender: {} as never,
				bridge: serverBridge,
				getEnvVars: () => ({}),
			});
			await expect(serverWorker.callMethod("go", [10], 0)).rejects.toThrow(
				/server loop stopped/,
			);
			// Every nested call restarts at 0: the depth never advances, so a
			// real cycle would recurse forever instead of stopping at 3.
			expect(new Set(serverDepths)).toEqual(new Set([0]));

			// Engine path: createWorker threads depth through the scoped env.
			const engineDepths: number[] = [];
			class Cycle {
				env: unknown;
				constructor(_ctx: object, env: unknown) {
					this.env = env;
				}
				async go(): Promise<unknown> {
					const devices = (
						this.env as {
							DEVICES: Record<string, { go: () => Promise<unknown> }>;
						}
					).DEVICES;
					return await devices.self.go();
				}
			}
			let engineWorker: ReturnType<typeof createWorker>;
			const engineBridge = async (
				_slug: string,
				method: string,
				args: unknown[],
				depth: number,
			): Promise<unknown> => {
				if (depth >= MAX_CALL_DEPTH) throw new Error("depth limit");
				engineDepths.push(depth);
				return engineWorker.callMethod(method, args, depth + 1);
			};
			await loadEntrypoint({ entrypoint: Cycle as never });
			const instance = new Cycle({}, { DEVICES: {} });
			engineWorker = createWorker(instance as never, {
				bridge: engineBridge,
			});
			await expect(engineWorker.callMethod("go", [], 0)).rejects.toThrow(
				/depth limit/,
			);
			expect(engineDepths).toEqual([0, 1, 2]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
