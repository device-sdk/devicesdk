import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	createHarness,
	type HarnessEntrypoint,
	runHarnessScenario,
} from "@devicesdk/core/harness";
import { afterEach, describe, expect, it } from "vitest";
import {
	findScenarioFile,
	loadScenarioFile,
	validateScenario,
} from "./test.js";
import { harnessModuleUrl, runDeviceIsolated } from "./testRunner.js";

const tempDirs: string[] = [];

async function makeDir(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "devicesdk-test-"));
	tempDirs.push(dir);
	return dir;
}

async function harness(): Promise<Awaited<ReturnType<typeof createHarness>>> {
	const cls = class {
		env: any;
		crons = { tick: "*/5 * * * *" };
		constructor(_c: unknown, env: unknown) {
			this.env = env;
		}
		async onDeviceConnect() {
			console.log("Device connected");
			await this.env.DEVICE.setGpioState(99, "high");
		}
		async onMessage(message: any) {
			if (message.type === "temperature_result") {
				await this.env.DEVICE.kv.put("last_temp", message.payload.celsius);
				await this.env.DEVICE.emitState("temp", message.payload.celsius);
			}
			if (message.type === "boom") throw new Error("handler exploded");
		}
		async onCron(name: string) {
			await this.env.DEVICE.getTemperature();
			await this.env.DEVICE.emitState("cron", name);
		}
		async handleTemperature(celsius: number) {
			await this.env.DEVICE.setGpioState(1, celsius > 25 ? "high" : "low");
		}
	};
	return createHarness({
		entrypoint: cls as unknown as HarnessEntrypoint,
		name: "demo",
		now: Date.UTC(2026, 0, 1, 0, 0, 0),
	});
}

afterEach(async () => {
	await Promise.all(
		tempDirs
			.splice(0)
			.map((dir) => fs.rm(dir, { recursive: true, force: true })),
	);
});

describe("validateScenario", () => {
	it("rejects steps with no action and steps with two actions", () => {
		expect(() => validateScenario({ steps: [{}] })).toThrow(
			/no action and no `expect`/,
		);
		expect(() =>
			validateScenario({ steps: [{ connect: true, disconnect: true }] }),
		).toThrow(/more than one action/);
	});

	it("rejects a malformed message/call/tick", () => {
		expect(() =>
			validateScenario({ steps: [{ message: { payload: {} } }] }),
		).toThrow(/string `type`/);
		expect(() => validateScenario({ steps: [{ tick: {} }] })).toThrow(
			/cron string or epoch-ms/,
		);
		expect(() => validateScenario({ steps: [{ call: { args: [] } }] })).toThrow(
			/method name or \{method, args\?\}/,
		);
	});

	it("accepts a full scenario", () => {
		const scenario = validateScenario({
			vars: { A: "1" },
			capabilities: ["set_gpio_state"],
			steps: [
				{ connect: true, expect: { commands: [{ type: "set_gpio_state" }] } },
				{ message: { type: "temperature_result", payload: { celsius: 20 } } },
				{ tick: "*/5 * * * *" },
				{ call: { method: "handleTemperature", args: [26] } },
				{ disconnect: true },
				{ expect: { state: { temp: 20 } } },
			],
		});
		expect(scenario.steps).toHaveLength(6);
	});
});

describe("runScenario", () => {
	it("passes when commands/logs/state/kv match", async () => {
		const h = await harness();
		const result = await runHarnessScenario(h, {
			steps: [
				{
					connect: true,
					expect: {
						commands: [
							{ type: "set_gpio_state", payload: { pin: 99, state: "high" } },
						],
						logs: [{ level: "log", contains: "Device connected" }],
					},
				},
				{
					message: { type: "temperature_result", payload: { celsius: 21.5 } },
					expect: { kv: { last_temp: 21.5 }, state: { temp: 21.5 } },
				},
				{
					tick: "*/5 * * * *",
					expect: {
						commands: [{ type: "get_temperature" }],
						state: { cron: "tick" },
					},
				},
				{ call: { method: "handleTemperature", args: [26] } },
				{ disconnect: true },
			],
		});
		expect(result).toMatchObject({ ok: true, steps: 5 });
	});

	it("reports command and log mismatches with the step index", async () => {
		const h = await harness();
		const result = await runHarnessScenario(h, {
			steps: [
				{
					connect: true,
					expect: {
						commands: [{ type: "set_pwm_state" }],
						logs: [{ contains: "nope" }],
					},
				},
			],
		});
		expect(result.ok).toBe(false);
		expect(result.errors[0].step).toBe(0);
		expect(result.errors[0].message).toContain('expected type "set_pwm_state"');
		expect(result.errors[0].message).toContain(
			'expected a * log containing "nope"',
		);
	});

	it("supports expected failures and stops after the first real failure", async () => {
		const expectedHarness = await harness();
		const expected = await runHarnessScenario(expectedHarness, {
			steps: [
				{ connect: true },
				{ message: { type: "boom" }, expect: { error: "handler exploded" } },
			],
		});
		expect(expected.ok).toBe(true);

		const unexpectedHarness = await harness();
		const unexpected = await runHarnessScenario(unexpectedHarness, {
			steps: [{ connect: true }, { message: { type: "boom" } }],
		});
		expect(unexpected.ok).toBe(false);
		expect(unexpected.errors[0].message).toContain("handler exploded");
	});
});

describe("scenario files", () => {
	it("prefers .ts over .json and loads both shapes", async () => {
		const dir = await makeDir();
		await fs.mkdir(path.join(dir, "tests"), { recursive: true });
		await fs.writeFile(
			path.join(dir, "tests", "demo.scenario.json"),
			JSON.stringify({ steps: [{ connect: true }] }),
		);
		await fs.writeFile(
			path.join(dir, "tests", "demo.scenario.ts"),
			'export default { description: "ts", steps: [{ connect: true }] };\n',
		);

		const found = await findScenarioFile(dir, "demo");
		expect(found?.endsWith("demo.scenario.ts")).toBe(true);

		const buildDir = path.join(dir, ".devicesdk", "build");
		const tsScenario = await loadScenarioFile(found as string, buildDir);
		expect(tsScenario.scenario).toBeUndefined();
		expect(tsScenario.scenarioUrl).toMatch(/demo\.scenario\.mjs$/);

		const jsonScenario = await loadScenarioFile(
			path.join(dir, "tests", "demo.scenario.json"),
			buildDir,
		);
		expect(jsonScenario.scenario?.steps).toHaveLength(1);
	});

	it("surfaces invalid JSON with the file path", async () => {
		const dir = await makeDir();
		await fs.mkdir(path.join(dir, "tests"), { recursive: true });
		const file = path.join(dir, "tests", "demo.scenario.json");
		await fs.writeFile(file, "{ not json");
		await expect(
			loadScenarioFile(file, path.join(dir, "build")),
		).rejects.toThrow(/Invalid JSON in .*demo\.scenario\.json/);
	});

	it("returns null when no scenario exists", async () => {
		const dir = await makeDir();
		expect(await findScenarioFile(dir, "missing")).toBeNull();
	});
});

describe("isolated runner", () => {
	it("kills a synchronous infinite loop without hanging the test process", async () => {
		const started = Date.now();
		const outcome = await runDeviceIsolated({
			harnessUrl: harnessModuleUrl(),
			bundleUrl: `data:text/javascript,${encodeURIComponent(
				"export class Loop { constructor(c,e){this.env=e} async onDeviceConnect(){ while(true){} } }",
			)}`,
			className: "Loop",
			vars: {},
			timeoutMs: 300,
		});
		expect(outcome.ok).toBe(false);
		if (!outcome.ok) expect(outcome.kind).toBe("timeout");
		expect(Date.now() - started).toBeLessThan(5000);
	});

	it("uses the shared engine semantics in the isolated child", async () => {
		const script = `
export class EngineSemantics {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() {
		await this.env.DEVICE.setGpioState(99, "high");
		await this.env.DEVICE.persistLog("warn", "engine-warn");
		await this.env.DEVICE.emitState("engine_state", 42);
	}
	async invalidPin() {
		await this.env.DEVICE.setGpioState(100, "high");
	}
}
`;
		const outcome = await runDeviceIsolated({
			harnessUrl: harnessModuleUrl(),
			bundleUrl: `data:text/javascript,${encodeURIComponent(script)}`,
			className: "EngineSemantics",
			vars: {},
			scenario: {
				steps: [
					{ connect: true },
					{
						call: { method: "invalidPin" },
						expect: { error: { contains: "invalid pin" } },
					},
				],
			},
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		expect(outcome.report.errors).toEqual([]);
		expect(outcome.report.commands?.map((c) => c.type)).toEqual([
			"set_gpio_state",
		]);
		expect(outcome.report.commands?.[0].payload).toEqual({
			pin: 99,
			state: "high",
		});
		expect(outcome.report.logs).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ level: "warn", message: "engine-warn" }),
			]),
		);
		expect(outcome.report.state).toEqual([
			expect.objectContaining({ entityId: "engine_state", value: 42 }),
		]);
	});

	it("reports commands and logs without a scenario too", async () => {
		const outcome = await runDeviceIsolated({
			harnessUrl: harnessModuleUrl(),
			bundleUrl: `data:text/javascript,${encodeURIComponent(
				"export class Smoke { constructor(_c, env) { this.env = env; } async onDeviceConnect() { console.log('up'); await this.env.DEVICE.setGpioState(4, 'high'); } }",
			)}`,
			className: "Smoke",
			vars: {},
		});
		if (!outcome.ok) throw new Error("the script did not run");
		expect(outcome.report.commands?.map((c) => c.type)).toEqual([
			"set_gpio_state",
		]);
		expect(outcome.report.logs?.[0]?.message).toContain("up");
	});

	it("runs a scenario delivered as JSON in the child and reports results", async () => {
		const outcome = await runDeviceIsolated({
			harnessUrl: harnessModuleUrl(),
			bundleUrl: `data:text/javascript,${encodeURIComponent(
				"export class Ok { constructor(c,e){this.env=e} async onDeviceConnect(){ console.log('ok') } }",
			)}`,
			className: "Ok",
			vars: {},
			scenario: {
				steps: [
					{
						connect: true,
						expect: { logs: [{ level: "log", contains: "ok" }] },
					},
				],
			},
		});
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.report.errors).toEqual([]);
			expect(outcome.report.logs?.[0]?.message).toBe(JSON.stringify(["ok"]));
		}
	});
});
