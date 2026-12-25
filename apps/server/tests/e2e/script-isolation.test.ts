import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type DeviceSim, TestServer } from "../harness";

// Each device script runs in its own thread: whatever it does to that thread,
// the server and the other devices keep working and the script starts again.

let srv: TestServer;

beforeAll(async () => {
	srv = await TestServer.start({ SCRIPT_BLOCK_TIMEOUT_MS: "1000" });
});

afterAll(async () => {
	await srv.stop();
});

async function waitFor<T>(fn: () => T | undefined | null | false): Promise<T> {
	const deadline = Date.now() + 8_000;
	while (Date.now() < deadline) {
		const value = fn();
		if (value) return value;
		await Bun.sleep(25);
	}
	throw new Error("waitFor timed out");
}

interface Setup {
	token: string;
	projectSlug: string;
	deviceSlug: string;
	deviceId: string;
	logs: (text: string) => string[];
	upload: (body: string) => Promise<void>;
	device: DeviceSim;
}

async function start(projectSlug: string, body: string): Promise<Setup> {
	const { auth, deviceSlug, deviceId } = await srv.scaffold({
		projectSlug,
		deviceSlug: "dev",
	});
	const upload = async (methods: string) => {
		const res = await srv.put(
			`/v1/projects/${projectSlug}/devices/${deviceSlug}/script`,
			{
				token: auth.token,
				body: {
					script: `export class Dev { constructor(ctx, env) { this.env = env; } ${methods} }`,
					entrypoint: "Dev",
				},
			},
		);
		expect(res.status).toBe(201);
	};
	await upload(body);
	const device = await srv.connectDevice(auth.token, projectSlug, deviceSlug);
	device.sendConnected();
	return {
		token: auth.token,
		projectSlug,
		deviceSlug,
		deviceId,
		upload,
		device,
		logs: (text) =>
			(
				srv.db
					.query(
						"SELECT message FROM device_logs WHERE device_id = ?1 ORDER BY created_at",
					)
					.all(deviceId) as { message: string }[]
			)
				.map((row) => row.message)
				.filter((message) => message.includes(text)),
	};
}

const deviceUrl = (s: Setup) =>
	`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}`;

describe("script isolation", () => {
	test("a loop that never ends only stops its own script, which starts again", async () => {
		const other = await start(
			"iso-other",
			`async echo(value) { return value; }`,
		);
		const s = await start(
			"iso-loop",
			`async onDeviceConnect() { console.log("started"); }
			 async onMessage(message) { if (message.type === "spin") for (;;) {} }`,
		);
		await waitFor(() => s.logs("started").length === 1);
		s.device.send({ type: "spin", payload: {} });
		await Bun.sleep(100);

		// While the thread is blocked: another script, the API and a command to
		// the same device all answer.
		const begin = performance.now();
		const echo = await srv.post(`${deviceUrl(other)}/call/echo`, {
			token: other.token,
			body: { args: ["hi"] },
		});
		expect(echo.status).toBe(200);
		const command = srv.post(`${deviceUrl(s)}/command`, {
			token: s.token,
			body: { type: "get_temperature", payload: {} },
		});
		const frame = await s.device.nextCommand();
		s.device.send({
			id: frame.id,
			type: "temperature_result",
			payload: { celsius: 21 },
		});
		expect((await command).status).toBe(200);
		expect(performance.now() - begin).toBeLessThan(900);

		await waitFor(() => s.logs("blocked its thread").length === 1);
		await waitFor(() => s.logs("started").length === 2);
		const status = await srv.get<{
			result: { last_error: { kind: string } | null };
		}>(`${deviceUrl(s)}/status`, { token: s.token });
		expect(status.body.result.last_error?.kind).toBe("crash");
		await s.device.close();
		await other.device.close();
	}, 20_000);

	test("process.exit() in a script does not stop the server", async () => {
		const s = await start(
			"iso-exit",
			`async onDeviceConnect() { console.log("started"); }
			 async onMessage(message) { if (message.type === "quit") process.exit(1); }`,
		);
		await waitFor(() => s.logs("started").length === 1);
		s.device.send({ type: "quit", payload: {} });
		await waitFor(() => s.logs("ended its thread").length === 1);
		await waitFor(() => s.logs("started").length === 2);
		expect((await srv.get("/health")).status).toBe(200);
		await s.device.close();
	}, 20_000);

	test("a loop while the script loads is stopped too", async () => {
		const s = await start(
			"iso-load",
			`static loop = (() => { for (;;) {} })();`,
		);
		await waitFor(() => s.logs("blocked its thread").length >= 1);
		await s.upload(`async onDeviceConnect() { console.log("fixed"); }`);
		const again = await srv.connectDevice(s.token, s.projectSlug, s.deviceSlug);
		again.sendConnected();
		await waitFor(() => s.logs("fixed").length === 1);
		await again.close();
	}, 20_000);

	test("a new version replaces an onDeviceConnect that never ends", async () => {
		const s = await start(
			"iso-hang",
			`async onDeviceConnect() { console.log("hanging"); await new Promise(() => {}); }`,
		);
		await waitFor(() => s.logs("hanging").length === 1);
		await s.upload(`async onDeviceConnect() { console.log("fixed"); }`);
		const again = await srv.connectDevice(s.token, s.projectSlug, s.deviceSlug);
		again.sendConnected();
		await waitFor(() => s.logs("fixed").length === 1);
		await again.close();
	}, 20_000);

	test("a rejected promise that nobody awaits reaches the device log", async () => {
		const s = await start(
			"iso-reject",
			`async onDeviceConnect() { (async () => { throw new Error("nobody waits"); })(); }`,
		);
		await waitFor(() => s.logs("nobody waits").length === 1);
		await s.device.close();
	}, 20_000);

	test("scripts do not share globals, and calls copy their values", async () => {
		const s = await start(
			"iso-rpc",
			`async set() { globalThis.leak = 1; return { fn: () => 1 }; }`,
		);
		const created = await srv.post(`/v1/projects/${s.projectSlug}/devices`, {
			token: s.token,
			body: { device_id: "second" },
		});
		expect(created.status).toBeLessThan(300);
		const uploaded = await srv.put(
			`/v1/projects/${s.projectSlug}/devices/second/script`,
			{
				token: s.token,
				body: {
					script: `export class Dev { constructor(ctx, env) { this.env = env; }
						async run() {
							const error = await this.env.DEVICES["dev"].set().catch((e) => e.message);
							return { error, leak: typeof globalThis.leak };
						} }`,
					entrypoint: "Dev",
				},
			},
		);
		expect(uploaded.status).toBe(201);
		const run = await srv.post<{
			result: { value: { error: string; leak: string } };
		}>(`/v1/projects/${s.projectSlug}/devices/second/call/run`, {
			token: s.token,
			body: { args: [] },
		});
		expect(run.status).toBe(200);
		expect(run.text).toContain("cannot contain functions");
		expect(run.text).toContain('"leak":"undefined"');
		await s.device.close();
	}, 20_000);
});
