import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AlertPayload } from "../../src/alerts/delivery";
import {
	type AlertRule,
	describeRule,
	matches,
	ValueRules,
} from "../../src/alerts/valueRules";
import { type DeviceSim, TestServer } from "../harness";

const alerts: AlertPayload[] = [];
const PATH = "/v1/projects/proj/devices/dev";
let hook: ReturnType<typeof Bun.serve>;
let srv: TestServer;
let token: string;
let deviceId: string;
let device: DeviceSim;

beforeAll(async () => {
	hook = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: async (request) => {
			alerts.push((await request.json()) as AlertPayload);
			return new Response();
		},
	});
	srv = await TestServer.start({
		ALERT_WEBHOOK_URL: `http://127.0.0.1:${hook.port}/`,
	});
	const scaffold = await srv.scaffold();
	token = scaffold.auth.token;
	deviceId = scaffold.deviceId;
	await srv.put(`${PATH}/script`, {
		token,
		body: {
			script: `export class Main {
				constructor(ctx, env) { this.env = env; }
				async onMessage(m) { if (m.type === "set") await this.env.DEVICE.emitState(m.payload.entity, m.payload.value); }
			}`,
			entrypoint: "Main",
		},
	});
	device = await srv.connectDevice(token, "proj", "dev");
	device.sendConnected();
});
afterAll(async () => {
	await device.close();
	await srv.stop();
	hook.stop(true);
});

const set = (entity: string, value: unknown) =>
	device.send({ type: "set", payload: { entity, value } });
async function sent(count: number) {
	const deadline = Date.now() + 4000;
	while (alerts.length < count) {
		if (Date.now() > deadline) throw new Error(`only ${alerts.length} alerts`);
		await Bun.sleep(10);
	}
	return alerts.splice(0);
}
async function create(body: Record<string, unknown>) {
	const response = await srv.post(`${PATH}/alerts`, { token, body });
	return {
		status: response.status,
		rule: (response.body as { result: AlertRule }).result,
	};
}
const list = async () =>
	(
		(await srv.get(`${PATH}/alerts`, { token })).body as {
			result: { rules: AlertRule[]; delivery: boolean };
		}
	).result;

describe("alerts by value", () => {
	test("alerts once above the limit and once when it is back", async () => {
		const { status, rule } = await create({
			name: "Greenhouse",
			entity_id: "temp",
			condition: "above",
			value: 30,
		});
		expect(status).toBe(201);
		for (const value of [29, 31, 32, 33]) set("temp", value);
		const [fired] = await sent(1);
		expect(fired).toMatchObject({
			event: "device.value_alert",
			device: { slug: "dev" },
			details: { rule_id: rule.id, limit: 30, value: 31 },
		});
		expect(fired.message).toBe(
			"Test Device (proj/dev) Greenhouse is 31 (above 30)",
		);
		expect(await list()).toMatchObject({
			delivery: true,
			rules: [{ id: rule.id, firing: true }],
		});
		set("temp", 30);
		const [normal] = await sent(1);
		expect(normal).toMatchObject({ event: "device.value_normal" });
		const gone = await srv.delete(`${PATH}/alerts/${rule.id}`, { token });
		expect(gone.status).toBe(200);
		expect(
			(await srv.delete(`${PATH}/alerts/${rule.id}`, { token })).status,
		).toBe(404);
	});

	test("waits for the time, which starts again when the value is fine", async () => {
		const { rule } = await create({
			entity_id: "door",
			condition: "equals",
			value: "open",
			for_seconds: 1,
		});
		set("door", "open");
		await Bun.sleep(600);
		set("door", "closed");
		set("door", "open");
		await Bun.sleep(600);
		expect(alerts).toEqual([]);
		const [fired] = await sent(1);
		expect(fired.message).toEndWith("door is open (equal to open for 1 s)");
		await srv.delete(`${PATH}/alerts/${rule.id}`, { token });
	});

	test("a new rule sees the current value and the readings of the board", async () => {
		set("level", 5);
		await Bun.sleep(100);
		await create({ entity_id: "level", condition: "below", value: 10 });
		expect((await sent(1))[0].details.value).toBe(5);
		await create({ entity_id: "temperature", condition: "above", value: 40 });
		device.send({
			type: "temperature_result",
			payload: { celsius: 55 },
		});
		expect((await sent(1))[0].details.value).toBe(55);
	});

	test("a muted device sends nothing", async () => {
		await srv.put(PATH, { token, body: { alerts_muted: true } });
		set("level", 50);
		await Bun.sleep(150);
		expect(alerts).toEqual([]);
		await srv.put(PATH, { token, body: { alerts_muted: false } });
	});

	test("rejects a limit that is not a number, and other users", async () => {
		expect(
			(await create({ entity_id: "x", condition: "above", value: "hot" }))
				.status,
		).toBe(400);
		const other = await srv.register({ email: "other@example.com" });
		expect(
			(await srv.get(`${PATH}/alerts`, { token: other.token })).status,
		).toBe(404);
	});
});

describe("rules across a restart", () => {
	const rulesWith = () => {
		const changes: string[] = [];
		const rules = new ValueRules(srv.db, (_, { firing, value }) =>
			changes.push(`${firing}:${value}`),
		);
		return { rules, changes };
	};

	test("a wait goes on, and a rule that fired does not fire again", async () => {
		const first = rulesWith();
		const rule = first.rules.create(deviceId, {
			name: null,
			entity_id: "restart",
			condition: "above",
			value: 1,
			for_seconds: 1,
		});
		first.rules.observe(deviceId, "restart", 2);
		first.rules.stop();
		await Bun.sleep(1050);
		expect(first.changes).toEqual([]);

		const second = rulesWith();
		second.rules.start();
		await Bun.sleep(50);
		expect(second.changes).toEqual(["true:null"]);
		second.rules.stop();

		const third = rulesWith();
		third.rules.start();
		third.rules.observe(deviceId, "restart", 3);
		await Bun.sleep(50);
		expect(third.changes).toEqual([]);
		third.rules.delete(deviceId, rule.id);
		third.rules.stop();
	});

	test("nothing fires while the device is offline", async () => {
		const { rules, changes } = rulesWith();
		srv.db.query("UPDATE devices SET connected = 0").run();
		const rule = rules.create(deviceId, {
			name: null,
			entity_id: "offline",
			condition: "above",
			value: 1,
			for_seconds: 1,
		});
		rules.observe(deviceId, "offline", 2);
		await Bun.sleep(1100);
		expect(changes).toEqual([]);
		srv.db.query("UPDATE devices SET connected = 1").run();
		rules.delete(deviceId, rule.id);
		rules.stop();
	});
});

test("comparisons and descriptions", () => {
	expect(matches("above", 30, "31")).toBeNull();
	expect(matches("above", 30, { a: 1 })).toBeNull();
	expect(matches("below", 30, 29.9)).toBe(true);
	expect(matches("equals", true, true)).toBe(true);
	expect(matches("not_equals", "on", "off")).toBe(true);
	const rule = { condition: "not_equals", value: "ok" } as AlertRule;
	expect(describeRule({ ...rule, for_seconds: 7200 })).toBe(
		"not equal to ok for 2 h",
	);
	expect(describeRule({ ...rule, for_seconds: 300 })).toBe(
		"not equal to ok for 5 min",
	);
});
