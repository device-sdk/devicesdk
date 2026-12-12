import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHarness } from "@devicesdk/core/harness";
import { type DeviceSim, TestServer, type WatcherSim } from "../harness";

/**
 * Parity check: the SAME device script and scenario run against the production
 * server (DeviceSession over a real WebSocket and bun:sqlite) and the shared
 * DeviceEngine through the harness. Commands, logs, KV, state and cron
 * definitions must match.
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
});
