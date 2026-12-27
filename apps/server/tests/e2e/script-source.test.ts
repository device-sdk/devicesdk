import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { scanScript } from "../../src/foundation/scriptValidator";
import { GALLERY } from "../../src/gallery/gallery";
import { TestServer } from "../harness";

// Scripts written in the dashboard editor: TypeScript, not bundled by the CLI.

let srv: TestServer;
let token: string;
const path = "/v1/projects/editor/devices/dev/script";

beforeAll(async () => {
	srv = await TestServer.start();
	token = (await srv.scaffold({ projectSlug: "editor" })).auth.token;
});
afterAll(() => srv.stop());

const upload = (script: string, entrypoint?: string) =>
	srv.put(path, { token, body: { script, entrypoint } });

const SCRIPT = `import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";
import { BME280 } from "@devicesdk/core/i2c";

interface Reading { value: number }
export default class Editor extends DeviceEntrypoint {
	private readonly factor: number = 2;
	double(reading: Reading): number { return reading.value * this.factor; }
	hasDriver() { return typeof BME280 === "function"; }
	fail() {
		throw new Error("on line 10");
	}
}`;

describe("TypeScript scripts", () => {
	test("run on the server and read back as they were written", async () => {
		const res = await upload(SCRIPT);
		expect(res.status).toBe(201);
		expect(
			(res.body as { result: { entrypoint: string } }).result.entrypoint,
		).toBe("default");
		const read = await srv.get(path, { token });
		expect((read.body as { result: { script: string } }).result.script).toBe(
			SCRIPT,
		);

		const device = await srv.connectDevice(token, "editor", "dev");
		const call = (method: string, args: unknown[] = []) =>
			srv.post(`/v1/projects/editor/devices/dev/call/${method}`, {
				token,
				body: { args },
			});
		expect((await call("double", [{ value: 21 }])).body).toMatchObject({
			result: { value: 42 },
		});
		expect((await call("hasDriver")).body).toMatchObject({
			result: { value: true },
		});
		await device.close();
	});

	test("can await a response in onDeviceConnect", async () => {
		await upload(`import { DeviceEntrypoint } from "@devicesdk/core";
export default class Waits extends DeviceEntrypoint {
	async onDeviceConnect() {
		const started = Date.now();
		await this.env.DEVICE.getTemperature();
		await this.env.DEVICE.emitState("waited_ms", Date.now() - started);
	}
}`);
		const watcher = await srv.connectWatcher(token, "editor", "dev");
		const device = await srv.connectDevice(token, "editor", "dev");
		device.startAutoAck();
		device.sendConnected();
		const frame = await watcher.waitFor(
			(event) =>
				event.event === "state" &&
				(event.data as { entity_id: string }).entity_id === "waited_ms",
		);
		// It used to wait for the 5 s limit of the connect handler.
		expect((frame.data as { value: number }).value).toBeLessThan(1000);
		watcher.close();
		await device.close();
	});

	test("keep the deployed class when several are exported", async () => {
		expect((await upload("export class A {}")).status).toBe(201);
		const two = "export class B {}\nexport class A {}";
		const res = await upload(two);
		expect(
			(res.body as { result: { entrypoint: string } }).result.entrypoint,
		).toBe("A");
		const none = await upload("export class B {}\nexport class C {}");
		expect(none.status).toBe(400);
	});

	test("report where the problem is", async () => {
		const res = await upload("export class A {\n\tx( {\n}");
		expect(res.status).toBe(400);
		const { errors } = res.body as { errors: { line: number }[] };
		expect(errors[0]?.line).toBe(3);

		const check = async (script: string) =>
			(
				(await srv.post(`${path}/check`, { token, body: { script } })).body as {
					result: { errors: { line?: number }[] };
				}
			).result.errors;
		expect((await check("export class A {\n\tx( {\n}"))[0]?.line).toBe(3);
		expect(
			(await check('import "left-pad";\nexport class A {}'))[0]?.line,
		).toBe(1);
		expect(await check("const x = 1;")).toHaveLength(1);
		expect(await check("export class A {}\nexport class B {}")).toEqual([]);
	});
});

test("type arguments of a call are not a comparison", () => {
	const source = `import { DeviceEntrypoint } from "@devicesdk/core";
export class A extends DeviceEntrypoint {
	count() { return this.env.DEVICE.kv.get<number>("count"); }
}`;
	expect(scanScript(source)).toMatchObject({ ok: true, language: "ts" });
	// A bundle of the CLI, where the same text compares.
	expect(
		scanScript("export class A { b() { return a<b>(c); } }"),
	).toMatchObject({ ok: true, language: "js" });
});

describe("gallery scripts", () => {
	for (const { id, script } of GALLERY.examples) {
		test(`${id} loads and connects`, async () => {
			const slug = `tpl-${id}`;
			await srv.scaffold({ projectSlug: slug }).then(async ({ auth }) => {
				const base = `/v1/projects/${slug}/devices/dev`;
				const res = await srv.put(`${base}/script`, {
					token: auth.token,
					body: { script },
				});
				expect(res.status).toBe(201);
				const device = await srv.connectDevice(auth.token, slug, "dev");
				device.startAutoAck();
				device.sendConnected();
				await Bun.sleep(150);
				const status = await srv.get(`${base}/status`, { token: auth.token });
				// The one for a battery sends the board to sleep.
				const connected = id !== "battery-thermometer";
				expect(status.body).toMatchObject({
					result: { connected, last_error: null },
				});
				await device.close();
				// Stops the thread of the script.
				await srv.delete(`/v1/projects/${slug}`, { token: auth.token });
			});
		});
	}
});
