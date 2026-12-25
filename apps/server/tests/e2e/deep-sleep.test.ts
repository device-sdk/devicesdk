import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import { type DeviceSim, TestServer, type TestUser } from "../harness";

/** Boards that sleep on purpose are not offline. */
let srv: TestServer;
let owner: TestUser;
let hook: ReturnType<typeof Bun.serve>;
const alerts: string[] = [];
const PATH = "/v1/projects/home/devices/shed";

const SCRIPT = `export class Main {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() {
		await this.env.DEVICE.emitState("boots", 1);
		await this.env.DEVICE.deepSleep(600);
		console.log("after sleep");
	}
}`;

beforeAll(async () => {
	hook = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			alerts.push(((await request.json()) as { event: string }).event);
			return new Response();
		},
	});
	srv = await TestServer.start({
		ALERT_WEBHOOK_URL: `http://127.0.0.1:${hook.port}/`,
		ALERT_OFFLINE_DELAY_SECONDS: "0",
	});
	owner = await srv.register({ email: "sleep@example.com" });
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "home", name: "Home" },
	});
	await srv.post("/v1/projects/home/devices", {
		token: owner.token,
		body: { device_id: "shed" },
	});
	await srv.put(`${PATH}/script`, {
		token: owner.token,
		body: { script: SCRIPT, entrypoint: "Main" },
	});
});
afterAll(async () => {
	await srv.stop();
	hook.stop(true);
});

async function status() {
	const { body } = await srv.get(`${PATH}/status`, { token: owner.token });
	return (body as { result: Record<string, unknown> }).result;
}

async function wake(): Promise<DeviceSim> {
	const sim = await srv.connectDevice(owner.token, "home", "shed");
	sim.sendConnected({ capabilities: [...DEVICE_COMMAND_TYPES] });
	return sim;
}

async function closed(sim: DeviceSim) {
	const deadline = Date.now() + 3000;
	while (!sim.closed) {
		if (Date.now() > deadline) throw new Error("still open");
		await Bun.sleep(10);
	}
}

const keepAwake = (keep_awake: boolean) =>
	srv.put(PATH, { token: owner.token, body: { keep_awake } });

describe("deep sleep", () => {
	test("the server closes the connection, and the board is asleep", async () => {
		// Twice, as a board that wakes up and sleeps again.
		for (let turn = 0; turn < 2; turn++) {
			const sim = await wake();
			const command = await sim.nextCommand();
			expect(command).toMatchObject({
				type: "deep_sleep",
				payload: { seconds: 600 },
			});
			expect((await status()).sleeping_until).toBeNull();
			sim.respond(String(command.id), "command_ack", {});
			await closed(sim);
			const now = await status();
			expect(now.connected).toBe(false);
			const seconds = (Number(now.sleeping_until) - Date.now()) / 1000;
			expect(seconds).toBeGreaterThan(590);
			expect(seconds).toBeLessThanOrEqual(600);
		}
		const { text } = await srv.get(`${PATH}/logs`, { token: owner.token });
		expect(text.match(/after sleep/g)).toHaveLength(2);
		// It worked until it slept: the version passed its trial.
		const versions = await srv.get(`${PATH}/script/versions`, {
			token: owner.token,
		});
		expect(versions.body).toMatchObject({ result: [{ verified: true }] });
		expect(alerts).toEqual([]);
	});

	test("a command says that the board sleeps", async () => {
		const response = await srv.post(`${PATH}/command`, {
			token: owner.token,
			body: { type: "get_temperature", payload: {} },
		});
		expect(response.status).toBe(503);
		expect(response.body).toMatchObject({
			code: "device_offline",
			error: expect.stringContaining("asleep until"),
		});
	});

	test("keep awake holds the sleep back until it is turned off", async () => {
		expect((await keepAwake(true)).body).toMatchObject({
			result: { keep_awake: true },
		});
		const sim = await wake();
		await expect(sim.nextCommand(200)).rejects.toThrow();
		expect(await status()).toMatchObject({
			connected: true,
			sleeping_until: null,
		});
		await keepAwake(false);
		const command = await sim.nextCommand();
		expect(command).toMatchObject({
			type: "deep_sleep",
			payload: { seconds: 600 },
		});
		sim.respond(String(command.id), "command_ack", {});
		await closed(sim);
		expect(Number((await status()).sleeping_until)).toBeGreaterThan(0);
	});

	test("a board that refuses to sleep stays online", async () => {
		const sim = await wake();
		const command = await sim.nextCommand();
		sim.respond(String(command.id), "command_error", { error: "no" });
		await Bun.sleep(50);
		expect(await status()).toMatchObject({
			connected: true,
			sleeping_until: null,
		});
		expect(alerts).not.toContain("device.offline");
		await sim.close();
	});

	test("a board that does not wake up is offline", async () => {
		await keepAwake(true);
		const sim = await wake();
		await expect(sim.nextCommand(100)).rejects.toThrow();
		alerts.length = 0;
		const sent = srv.post(`${PATH}/command`, {
			token: owner.token,
			body: { type: "deep_sleep", payload: { seconds: 1 } },
		});
		// A command of the user is not held back.
		const command = await sim.nextCommand();
		sim.respond(String(command.id), "command_ack", {});
		expect((await sent).status).toBe(200);
		await closed(sim);
		const row = srv.db
			.query(
				"SELECT sleeping_until, sleep_deadline, offline_since FROM devices",
			)
			.get() as Record<string, number>;
		expect(row.sleep_deadline - row.sleeping_until).toBe(60_050);
		expect(row.offline_since).toBe(row.sleep_deadline);
		expect(alerts).toEqual([]);
	});
});
