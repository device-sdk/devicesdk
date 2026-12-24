import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import type { AlertPayload } from "../../src/alerts/delivery";
import { AlertService } from "../../src/alerts/service";
import { createLogger } from "../../src/foundation/logger";
import { installCrashIsolation } from "../../src/runtime/crashIsolation";
import { TestServer } from "../harness";

const BOOM_SCRIPT = `
export class Boom {
	async onMessage(message) {
		if (message.type === "explode") throw new Error("handler-explosion");
		if (message.type === "explode-later") {
			setTimeout(() => { throw new Error("timer-explosion"); }, 5);
		}
	}
}
`;

interface Received {
	path: string;
	headers: Headers;
	raw: string;
	body: Record<string, unknown>;
}

/** Local stand-in for the operator's webhook and ntfy server. */
class Receiver {
	requests: Received[] = [];
	/** Statuses to answer with, in order; 200 once exhausted. */
	statuses: number[] = [];
	private server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			const raw = await request.text();
			this.requests.push({
				path: new URL(request.url).pathname,
				headers: request.headers,
				raw,
				body: JSON.parse(raw),
			});
			const status = this.statuses.shift() ?? 200;
			return new Response(null, {
				status,
				headers: status === 302 ? { Location: "/elsewhere" } : {},
			});
		},
	});

	get url(): string {
		return `http://127.0.0.1:${this.server.port}`;
	}
	events(): string[] {
		return this.requests.map((r) => (r.body as { event: string }).event);
	}
	async waitFor(count: number, timeoutMs = 3000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (this.requests.length < count) {
			if (Date.now() > deadline) {
				throw new Error(
					`expected ${count} alerts, got ${this.requests.length}`,
				);
			}
			await Bun.sleep(10);
		}
	}
	stop(): void {
		this.server.stop(true);
	}
}

let hook: Receiver;
let srv: TestServer;

beforeEach(() => {
	hook = new Receiver();
});
afterEach(async () => {
	await srv.stop();
	hook.stop();
});

const boot = (env: Record<string, string> = {}) =>
	TestServer.start({
		ALERT_WEBHOOK_URL: `${hook.url}/hook`,
		ALERT_OFFLINE_DELAY_SECONDS: "0",
		...env,
	});

async function online(auth: { token: string }) {
	const device = await srv.connectDevice(auth.token, "proj", "dev");
	device.sendConnected();
	await Bun.sleep(80);
	return device;
}

async function deployBoom(token: string) {
	const res = await srv.put("/v1/projects/proj/devices/dev/script", {
		token,
		body: { script: BOOM_SCRIPT, entrypoint: "Boom" },
	});
	expect(res.status).toBe(201);
}

describe("alerts", () => {
	test("an outage alerts once and then reports the recovery", async () => {
		srv = await boot({ ALERT_WEBHOOK_SECRET: "s3cret" });
		const { auth } = await srv.scaffold();
		await deployBoom(auth.token);
		const device = await online(auth);
		expect(hook.requests).toHaveLength(0);

		await device.close();
		await hook.waitFor(1);
		const again = await online(auth);
		await hook.waitFor(2);
		expect(hook.events()).toEqual(["device.offline", "device.online"]);

		const offline = hook.requests[0].body as unknown as AlertPayload;
		expect(offline.project).toEqual({ slug: "proj", name: "Test Project" });
		expect(offline.device).toEqual({ slug: "dev", name: "Test Device" });
		expect(offline.message).toContain("proj/dev");

		const signature = hook.requests[0].headers.get("x-devicesdk-signature");
		const [, t, mac] = signature?.match(/^t=(\d+),v1=([a-f0-9]{64})$/) ?? [];
		expect(mac).toBe(
			createHmac("sha256", "s3cret")
				.update(`${t}.${hook.requests[0].raw}`)
				.digest("hex"),
		);
		await again.close();
	});

	test("a reconnect inside the delay stays silent", async () => {
		srv = await boot({ ALERT_OFFLINE_DELAY_SECONDS: "1" });
		const { auth, deviceId } = await srv.scaffold();
		await deployBoom(auth.token);
		await (await online(auth)).close();
		const device = await online(auth);
		await Bun.sleep(1200);
		expect(hook.requests).toHaveLength(0);
		const row = srv.db
			.query("SELECT offline_since FROM devices WHERE id = ?1")
			.get(deviceId);
		expect(row).toEqual({ offline_since: null });
		await device.close();
	});

	test("script errors alert once per cooldown", async () => {
		srv = await boot({ ALERT_OFFLINE_DELAY_SECONDS: "600" });
		const { auth } = await srv.scaffold();
		await deployBoom(auth.token);
		const device = await online(auth);
		for (let i = 0; i < 3; i++) device.send({ type: "explode" });
		await hook.waitFor(1);
		await Bun.sleep(100);
		expect(hook.events()).toEqual(["device.script_error"]);
		const alert = hook.requests[0].body as unknown as AlertPayload;
		expect(alert.message).toContain("handler-explosion");
		expect(alert.details.kind).toBe("onMessage");
		await device.close();
	});

	test("an async script crash alerts too", async () => {
		srv = await boot({ ALERT_OFFLINE_DELAY_SECONDS: "600" });
		const isolation = installCrashIsolation({
			logger: createLogger(srv.services.config),
		});
		try {
			const { auth } = await srv.scaffold();
			await deployBoom(auth.token);
			const device = await online(auth);
			device.send({ type: "explode-later" });
			await hook.waitFor(1);
			const alert = hook.requests[0].body as unknown as AlertPayload;
			expect(alert.message).toContain("timer-explosion");
			expect(alert.details.kind).toBe("async");
			expect(hook.requests[0].raw).not.toContain("/scripts/");
			await device.close();
		} finally {
			isolation.uninstall();
		}
	});

	test("a muted device stays silent, even when unmuted mid-outage", async () => {
		srv = await boot();
		const { auth } = await srv.scaffold();
		await deployBoom(auth.token);
		const path = "/v1/projects/proj/devices/dev";
		const muted = await srv.put(path, {
			token: auth.token,
			body: { alerts_muted: true },
		});
		expect(muted.body).toMatchObject({
			result: { alerts_muted: true, name: "Test Device" },
		});
		const device = await online(auth);
		device.send({ type: "explode" });
		await Bun.sleep(50);
		await device.close();
		await Bun.sleep(100);
		expect(hook.requests).toHaveLength(0);
		await srv.put(path, { token: auth.token, body: { alerts_muted: false } });
		expect((await srv.get(path, { token: auth.token })).body).toMatchObject({
			result: { alerts_muted: false },
		});
		await Bun.sleep(100);
		expect(hook.requests).toHaveLength(0);
	});

	test("an outage survives a restart without repeating the alert", async () => {
		srv = await boot({ ALERT_OFFLINE_DELAY_SECONDS: "600" });
		const { deviceId } = await srv.scaffold();
		srv.db.query("UPDATE devices SET connected = 1").run();
		const restart = () => {
			const service = new AlertService({
				db: srv.db,
				config: { ...srv.services.config.alerts, offlineDelayMs: 30 },
				logger: createLogger(srv.services.config),
			});
			service.start();
			srv.db.query("UPDATE devices SET connected = 0").run();
			return service;
		};
		const first = restart();
		await hook.waitFor(1);
		first.stop();
		const second = restart();
		await Bun.sleep(100);
		expect(hook.events()).toEqual(["device.offline"]);
		second.deviceOnline(deviceId);
		await hook.waitFor(2);
		expect(hook.events()).toEqual(["device.offline", "device.online"]);
		second.stop();
	});

	test("server errors are retried, client errors and redirects are not", async () => {
		srv = await boot();
		const { deviceId } = await srv.scaffold();
		hook.statuses = [500, 503, 200];
		srv.services.alerts.scriptError(deviceId, "load", "boom");
		await hook.waitFor(3);
		await Bun.sleep(80);
		expect(hook.requests).toHaveLength(3);

		for (const status of [400, 302]) {
			hook.requests = [];
			hook.statuses = [status];
			expect(await srv.services.alerts.sendTest()).toEqual([
				{ target: "webhook", ok: false, status, error: `HTTP ${status}` },
			]);
			await Bun.sleep(80);
			expect(hook.requests).toHaveLength(1);
		}
	});

	test("ntfy receives a JSON publish with the topic and token", async () => {
		srv = await boot({
			ALERT_WEBHOOK_URL: "",
			ALERT_NTFY_URL: `${hook.url}/base/my-topic`,
			ALERT_NTFY_TOKEN: "tk_test",
		});
		const { auth } = await srv.scaffold();
		const res = await srv.post("/v1/admin/alerts/test", { token: auth.token });
		expect(res.body).toEqual({
			success: true,
			result: {
				deliveries: [{ target: "ntfy", ok: true, status: 200, error: null }],
			},
		});
		expect(hook.requests[0].path).toBe("/base");
		expect(hook.requests[0].headers.get("authorization")).toBe(
			"Bearer tk_test",
		);
		expect(hook.requests[0].body).toMatchObject({ topic: "my-topic" });
	});

	test("without a target nothing is recorded and the test route is a 409", async () => {
		srv = await boot({ ALERT_WEBHOOK_URL: "" });
		const { auth, deviceId } = await srv.scaffold();
		const res = await srv.post("/v1/admin/alerts/test", { token: auth.token });
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({ code: "alerts_disabled" });
		srv.services.alerts.deviceOffline(deviceId);
		expect(
			srv.db
				.query("SELECT offline_since FROM devices WHERE id = ?1")
				.get(deviceId),
		).toEqual({ offline_since: null });
	});
});
