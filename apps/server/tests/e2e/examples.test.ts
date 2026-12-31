import { afterAll, beforeAll, expect, test } from "bun:test";
import { TestServer } from "../harness";

let srv: TestServer;
let token: string;
beforeAll(async () => {
	srv = await TestServer.start();
	({ token } = await srv.register());
});
afterAll(() => srv.stop());

test("the gallery needs an account", async () => {
	expect((await srv.get("/v1/examples")).status).toBe(401);
});

test("lists the automations and returns one for a board", async () => {
	const list = await srv.get("/v1/examples", { token });
	expect(list.status).toBe(200);
	const { examples } = (
		list.body as { result: { examples: { id: string; boards: string[] }[] } }
	).result;
	expect(examples.length).toBeGreaterThan(15);

	const res = await srv.get(
		"/v1/examples/garage-door?device_type=esp32&device_id=garage&time_zone=Europe/Lisbon",
		{ token },
	);
	expect(res.status).toBe(200);
	const { result } = res.body as { result: Record<string, unknown> };
	expect(result).toMatchObject({
		board: "esp32",
		pins: [
			{ name: "DOOR_PIN", pin: 18 },
			{ name: "RELAY_PIN", pin: 19 },
		],
		panel: [{ type: "switch", device: "garage", method: "setDoor" }],
	});
	expect(result.script).toContain("const RELAY_PIN = 19;");
	expect(result.script).toContain('const TIME_ZONE = "Europe/Lisbon";');
});

test("says why an automation is not available", async () => {
	const cases = [
		["/v1/examples/nothing", 404],
		["/v1/examples/wake-up-light?device_type=esp32", 400],
		["/v1/examples/blink?device_type=esp8266", 400],
		["/v1/examples/pet-feeder?time_zone=Mars/Base", 400],
		["/v1/examples/blink?links=LIGHT_DEVICE:hall", 400],
		['/v1/examples/wireless-switch?links=LIGHT_DEVICE:"', 400],
	] as const;
	for (const [path, status] of cases) {
		expect({ path, status: (await srv.get(path, { token })).status }).toEqual({
			path,
			status,
		});
	}
});

test("a script gets the names of the other devices", async () => {
	const res = await srv.get(
		"/v1/examples/good-night?links=LIGHT_DEVICE:hall,GARAGE_DEVICE:cars",
		{ token },
	);
	const { result } = res.body as { result: { script: string } };
	expect(result.script).toContain('const LIGHT_DEVICE = "hall";');
	expect(result.script).toContain('const GARAGE_DEVICE = "cars";');
});

test("a device accepts everything that an automation has", async () => {
	const { auth } = await srv.scaffold({
		projectSlug: "home",
		deviceSlug: "heater",
	});
	const { token } = auth;
	const base = "/v1/projects/home/devices/heater";
	const { result } = (
		await srv.get("/v1/examples/thermostat?device_id=heater", { token })
	).body as {
		result: {
			script: string;
			entities: object[];
			alerts: object[];
			panel: object[];
		};
	};
	for (const res of [
		await srv.put(`${base}/entities`, {
			token,
			body: { entities: result.entities },
		}),
		await srv.post(`${base}/alerts`, {
			token,
			body: result.alerts[0] as object,
		}),
		await srv.put("/v1/projects/home/panel", {
			token,
			body: { cards: result.panel },
		}),
		await srv.put(`${base}/script`, { token, body: { script: result.script } }),
	]) {
		expect(res.status).toBeLessThan(300);
	}
});
