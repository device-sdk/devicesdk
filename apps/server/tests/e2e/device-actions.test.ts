import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { callDeviceMethod } from "../../src/foundation/deviceActions";
import { signWebhook } from "../../src/foundation/webhookSignature";
import { TestServer } from "../harness";

const SCRIPT = `
export class Lamp {
	constructor(ctx, env) { this.env = env; }
	async onMessage() {}
	async add(a, b) { return a + b; }
	async nothing() {}
	async big() { return 1n; }
	async boom() { throw new Error("lamp is broken"); }
	async slow() { await new Promise((r) => setTimeout(r, 300)); }
	async light() { await this.env.DEVICE.setGpioState(2, "high"); return "on"; }
	async hook(event) { return event; }
	async dim(level, { time = max(1, 2), on } = {}) {}
	get secret() { throw new Error("getter"); }
	#hidden() {}
}
`;

const DEVICE = "/v1/projects/proj/devices/dev";
let srv: TestServer;
let token: string;
let deviceId: string;

beforeAll(async () => {
	srv = await TestServer.start();
	const scaffold = await srv.scaffold();
	token = scaffold.auth.token;
	deviceId = scaffold.deviceId;
});
afterAll(() => srv.stop());

const call = (method: string, args?: unknown[]) =>
	srv.post(`${DEVICE}/call/${method}`, { token, body: args ? { args } : {} });

async function scopedToken(scopes: string[]): Promise<string> {
	const res = await srv.post("/v1/tokens", {
		token,
		body: { description: scopes.join(), scopes },
	});
	return (res.body as { result: { token: string } }).result.token;
}

describe("POST /call/:method", () => {
	test("needs a deployed script", async () => {
		const res = await call("add", [1, 2]);
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({ code: "no_deployed_script" });
		const deploy = await srv.put(`${DEVICE}/script`, {
			token,
			body: { script: SCRIPT, entrypoint: "Lamp" },
		});
		expect(deploy.status).toBe(201);
	});

	test("lists what can be called", async () => {
		const res = await srv.get(`${DEVICE}/methods`, { token });
		const { result } = res.body as {
			result: { available: boolean; methods: { name: string }[] };
		};
		expect(result.available).toBe(true);
		expect(result.methods.map(({ name }) => name)).toEqual([
			"add",
			"nothing",
			"big",
			"boom",
			"slow",
			"light",
			"hook",
			"dim",
		]);
		expect(result.methods[0]).toEqual({ name: "add", params: "a, b" });
		expect(result.methods[7]).toEqual({
			name: "dim",
			params: "level, { time = max(1, 2), on } = {}",
		});
	});

	test("returns the value, also while the device is offline", async () => {
		expect((await call("add", [2, 3])).body).toEqual({
			success: true,
			result: { value: 5 },
		});
		expect((await call("nothing")).body).toEqual({
			success: true,
			result: { value: null },
		});
	});

	test("lifecycle hooks and unknown methods are 404 and not a script error", async () => {
		for (const method of ["onMessage", "constructor", "ghost", "toString"]) {
			const res = await call(method);
			expect(res.status).toBe(404);
			expect(res.body).toMatchObject({ code: "method_not_found" });
		}
		expect((await call("not-a-name")).status).toBe(400);
		const status = await srv.get(`${DEVICE}/status`, { token });
		expect(status.body).toMatchObject({ result: { last_error: null } });
	});

	test("reports script failures without server paths", async () => {
		const res = await call("boom");
		expect(res.status).toBe(500);
		expect(res.body).toMatchObject({
			code: "script_error",
			error: "Error: lamp is broken",
		});
		expect((await call("big")).body).toMatchObject({
			code: "result_not_serializable",
		});
		expect((await call("light")).body).toMatchObject({ code: "script_error" });
	});

	test("a method can drive the connected hardware", async () => {
		const device = await srv.connectDevice(token, "proj", "dev");
		device.sendConnected();
		await Bun.sleep(100);
		const pending = call("light");
		expect(await device.nextCommand()).toMatchObject({
			type: "set_gpio_state",
			payload: { pin: 2, state: "high" },
		});
		expect((await pending).body).toMatchObject({ result: { value: "on" } });
		await device.close();
	});

	test("an offline device runs the newest deploy", async () => {
		await srv.put(`${DEVICE}/script`, {
			token,
			body: {
				script: SCRIPT.replace("a + b", "a * b"),
				entrypoint: "Lamp",
			},
		});
		expect((await call("add", [4, 5])).body).toMatchObject({
			result: { value: 20 },
		});
	});

	test("times out instead of hanging the request", async () => {
		const row = srv.db
			.query(
				"SELECT p.id, p.user_id FROM projects p JOIN devices d ON d.project_id = p.id WHERE d.id = ?1",
			)
			.get(deviceId) as { id: string; user_id: string };
		const outcome = await callDeviceMethod(
			srv.services,
			{
				userId: row.user_id,
				projectId: row.id,
				projectSlug: "proj",
				deviceId,
				deviceSlug: "dev",
			},
			"slow",
			[],
			50,
		);
		expect(outcome).toMatchObject({
			status: 504,
			body: { code: "action_timeout" },
		});
	});

	test("needs the write scope and a bounded body", async () => {
		const read = await scopedToken(["read"]);
		const denied = await srv.post(`${DEVICE}/call/add`, {
			token: read,
			body: {},
		});
		expect(denied.status).toBe(403);
		const large = await call("add", ["x".repeat(70_000)]);
		expect(large.status).toBe(413);
	});
});

describe("webhooks", () => {
	let id: string;
	let secret: string;
	let path: string;

	const send = (raw: string, headers: Record<string, string>) =>
		srv.post(path, { rawBody: raw, headers });

	beforeAll(async () => {
		const res = await srv.post(`${DEVICE}/webhooks`, {
			token,
			body: { method: "hook" },
		});
		expect(res.status).toBe(201);
		({ id, secret, path } = (
			res.body as { result: { id: string; secret: string; path: string } }
		).result);
	});

	test("a signed request runs the method with the event", async () => {
		const raw = JSON.stringify({ hello: "world" });
		const res = await send(raw, {
			"X-DeviceSDK-Signature": signWebhook(secret, raw, Date.now()),
			"X-Custom": "yes",
			Cookie: "a=b",
		});
		expect(res.status).toBe(200);
		const { value } = (
			res.body as {
				result: {
					value: { body: unknown; headers: Record<string, string> };
				};
			}
		).result;
		expect(value.body).toEqual({ hello: "world" });
		expect(value.headers["x-custom"]).toBe("yes");
		expect(value.headers.cookie).toBeUndefined();
		expect(value.headers["x-devicesdk-signature"]).toBeUndefined();
	});

	test("accepts a GitHub-style signature and non-JSON bodies", async () => {
		const raw = "plain text";
		const mac = createHmac("sha256", secret).update(raw).digest("hex");
		const res = await send(raw, {
			"X-Hub-Signature-256": `sha256=${mac}`,
			"Content-Type": "text/plain",
		});
		expect(res.body).toMatchObject({ result: { value: { body: raw } } });
	});

	test("rejects unsigned, tampered, stale and unknown requests alike", async () => {
		const raw = "{}";
		const now = Date.now();
		const good = signWebhook(secret, raw, now);
		const attempts = [
			await send(raw, {}),
			await send('{"x":1}', { "X-DeviceSDK-Signature": good }),
			await send(raw, {
				"X-DeviceSDK-Signature": signWebhook(secret, raw, now - 301_000),
			}),
			await send(raw, { "X-DeviceSDK-Signature": "garbage" }),
			await srv.post("/v1/hooks/unknown", {
				rawBody: raw,
				headers: { "X-DeviceSDK-Signature": good },
			}),
		];
		for (const res of attempts) {
			expect(res.status).toBe(401);
			expect(res.body).toEqual(attempts[0].body);
		}
	});

	test("secrets are encrypted at rest and never listed", async () => {
		const row = srv.db
			.query("SELECT secret FROM device_webhooks WHERE id = ?1")
			.get(id) as { secret: string };
		expect(row.secret).not.toContain(secret);
		const list = await srv.get(`${DEVICE}/webhooks`, { token });
		expect(list.text).not.toContain(secret);
		expect(list.body).toMatchObject({
			result: { webhooks: [{ id, method: "hook", path }] },
		});
	});

	test("only an admin token can create or delete one", async () => {
		const write = await scopedToken(["read", "write"]);
		const create = await srv.post(`${DEVICE}/webhooks`, {
			token: write,
			body: { method: "hook" },
		});
		expect(create.status).toBe(403);
		const other = await srv.register();
		const foreign = await srv.delete(`${DEVICE}/webhooks/${id}`, {
			token: other.token,
		});
		expect(foreign.status).toBe(404);
		const removed = await srv.delete(`${DEVICE}/webhooks/${id}`, { token });
		expect(removed.status).toBe(200);
		const raw = "{}";
		const after = await send(raw, {
			"X-DeviceSDK-Signature": signWebhook(secret, raw, Date.now()),
		});
		expect(after.status).toBe(401);
	});

	test("deleting the device deletes its webhooks", async () => {
		await srv.post(`${DEVICE}/webhooks`, { token, body: { method: "hook" } });
		await srv.delete(DEVICE, { token });
		expect(
			srv.db.query("SELECT COUNT(*) AS n FROM device_webhooks").get(),
		).toEqual({ n: 0 });
	});
});
