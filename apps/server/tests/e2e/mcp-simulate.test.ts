import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	acquireSimulationSlot,
	activeSimulations,
	MAX_CONCURRENT_SIMULATIONS,
	releaseSimulationSlot,
	resetSimulationSlots,
} from "../../src/mcp/simulation";
import { TestServer, type TestUser } from "../harness";

const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface ToolOutcome {
	isError: boolean;
	structured: Record<string, unknown>;
}

let srv: TestServer;
let owner: TestUser;

function toolCall(name: string, args: Record<string, unknown>) {
	return {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	};
}

async function simulate(
	token: string,
	args: Record<string, unknown>,
): Promise<ToolOutcome> {
	const res = await srv.post("/mcp", {
		token,
		headers: MCP_HEADERS,
		body: toolCall("devicesdk_simulate", args),
	});
	const result = (
		res.body as {
			result?: {
				structuredContent?: Record<string, unknown>;
				isError?: boolean;
			};
		}
	).result;
	return {
		isError: result?.isError ?? false,
		structured: result?.structuredContent ?? {},
	};
}

function resultOf(outcome: ToolOutcome): Record<string, unknown> {
	expect(outcome.isError).toBe(false);
	expect(outcome.structured.success).toBe(true);
	return outcome.structured.result as Record<string, unknown>;
}

async function healthy(token: string): Promise<void> {
	const res = await srv.post("/mcp", {
		token,
		headers: MCP_HEADERS,
		body: toolCall("devicesdk_whoami", {}),
	});
	const result = (
		res.body as { result?: { structuredContent?: { success?: boolean } } }
	).result;
	expect(result?.structuredContent?.success).toBe(true);
}

const SCRIPT = `export class Sim {
	constructor(_ctx, env) { this.env = env; }
	crons = { tick: "*/5 * * * *" };
	async onDeviceConnect() {
		console.log("connected");
		await this.env.DEVICE.setGpioState(99, "high");
		await this.env.DEVICE.kv.put("boots", 1);
	}
	async onMessage(message) {
		if (message.type === "temperature_result") {
			await this.env.DEVICE.kv.put("temp", message.payload.celsius);
			await this.env.DEVICE.emitState("temperature", message.payload.celsius);
		}
	}
	async onCron(name) {
		await this.env.DEVICE.setGpioState(99, "low");
		await this.env.DEVICE.emitState("cron", name);
	}
	async ping(value) {
		return value * 2;
	}
}
`;

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-simulate-${crypto.randomUUID()}@example.com`,
	});
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "sim", name: "Simulation" },
	});
	await srv.post("/v1/projects/sim/devices", {
		token: owner.token,
		body: { device_id: "dev", name: "Sim device" },
	});
	await srv.post("/v1/projects/sim/devices", {
		token: owner.token,
		body: { device_id: "empty", name: "No script yet" },
	});
});

afterAll(async () => {
	await srv.stop();
});

describe("devicesdk_simulate", () => {
	test("runs a bundle through connect/message/tick/call and reports everything", async () => {
		const outcome = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: SCRIPT,
			entrypoint: "Sim",
			steps: [
				{ connect: true },
				{
					message: {
						type: "temperature_result",
						payload: { celsius: 21.5 },
					},
				},
				{ tick: "*/5 * * * *" },
				{ call: { method: "ping", args: [21] } },
				{ disconnect: true },
			],
		});

		const result = resultOf(outcome);
		expect(result).toMatchObject({
			project_id: "sim",
			device_id: "dev",
			script_source: "inline",
			ok: true,
			steps: 5,
			content_trust: "untrusted",
		});
		expect(result.commands).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "set_gpio_state",
					payload: { pin: 99, state: "high" },
				}),
				expect.objectContaining({
					type: "set_gpio_state",
					payload: { pin: 99, state: "low" },
				}),
			]),
		);
		expect(result.kv).toMatchObject({ boots: 1, temp: 21.5 });
		expect(result.state).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ entityId: "temperature", value: 21.5 }),
				expect.objectContaining({ entityId: "cron", value: "tick" }),
			]),
		);
		expect(
			(result.logs as { level: string; message: string }[]).some(
				(line) => line.level === "log" && line.message === "connected",
			),
		).toBe(true);
		expect(result.errors).toEqual([]);
	});

	test("commandResponses override defaults and capabilities gate commands", async () => {
		const withResponse = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: SCRIPT,
			entrypoint: "Sim",
			steps: [
				{ connect: true },
				{ message: { type: "temperature_result", payload: { celsius: 1 } } },
			],
			commandResponses: {
				get_temperature: {
					response: {
						type: "temperature_result",
						payload: { celsius: 30 },
					},
				},
			},
		});
		// The message payload is what the script stores; assert the harness did
		// answer with the programmed response by running a script that reads it.
		expect(resultOf(withResponse).ok).toBe(true);

		const readScript = SCRIPT.replace(
			'await this.env.DEVICE.setGpioState(99, "high");',
			'const r = await this.env.DEVICE.getTemperature();\n\t\tawait this.env.DEVICE.kv.put("temp", r.payload.celsius);',
		);
		const withRead = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: readScript,
			entrypoint: "Sim",
			steps: [{ connect: true }],
			commandResponses: {
				get_temperature: {
					response: {
						type: "temperature_result",
						payload: { celsius: 30 },
					},
				},
			},
		});
		expect(resultOf(withRead).kv).toMatchObject({ temp: 30 });

		const gated = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: readScript,
			entrypoint: "Sim",
			steps: [{ connect: true }],
			capabilities: ["set_gpio_state"],
		});
		const gatedResult = resultOf(gated);
		expect(gatedResult.ok).toBe(false);
		expect((gatedResult.errors as { message: string }[])[0].message).toContain(
			"command_not_supported",
		);
	});

	test("simulates the deployed script when `script` is omitted", async () => {
		const deploy = await srv.put("/v1/projects/sim/devices/dev/script", {
			token: owner.token,
			body: { script: SCRIPT, entrypoint: "Sim" },
		});
		expect([200, 201]).toContain(deploy.status);

		const outcome = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			steps: [{ connect: true }],
		});
		const result = resultOf(outcome);
		expect(result.script_source).toBe("deployed");
		expect(typeof result.version_id).toBe("string");
	});

	test("errors are actionable: no script, invalid script, entrypoint mismatch", async () => {
		const none = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "empty",
			steps: [{ connect: true }],
		});
		expect(none.isError).toBe(true);
		expect((none.structured.error as { code: string }).code).toBe(
			"invalid_request",
		);

		const broken = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: "export class Broken {",
		});
		expect(broken.isError).toBe(true);
		expect((broken.structured.error as { code: string }).code).toBe(
			"invalid_request",
		);

		const mismatch = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: SCRIPT,
			entrypoint: "Nope",
		});
		expect(mismatch.isError).toBe(true);
		expect(
			(mismatch.structured.error as { message: string }).message,
		).toContain('does not export "Nope"');
	});

	test("requires the write scope (it executes code)", async () => {
		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["read"], description: "read only" },
		});
		const readToken = (created.body as { result: { token: string } }).result
			.token;
		const outcome = await simulate(readToken, {
			projectId: "sim",
			deviceId: "dev",
			script: SCRIPT,
		});
		expect(outcome.isError).toBe(true);
		expect((outcome.structured.error as { code: string }).code).toBe(
			"insufficient_scope",
		);
	});

	test("adversarial: infinite loop, huge allocation, async throw, console flood, fetch", async () => {
		const loopStart = Date.now();
		const loop = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				"export class Loop { constructor(_c, env) { this.env = env; } async onDeviceConnect() { while (true) {} } }",
			entrypoint: "Loop",
			timeoutMs: 500,
		});
		expect(loop.isError).toBe(true);
		expect((loop.structured.error as { code: string }).code).toBe(
			"simulation_timeout",
		);
		expect(Date.now() - loopStart).toBeLessThan(5000);
		await healthy(owner.token);

		const allocStart = Date.now();
		const alloc = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				"export class Alloc { constructor(_c, env) { this.env = env; } async onDeviceConnect() { const a = []; for (;;) a.push(new Array(1_000_000).fill(1)); } }",
			entrypoint: "Alloc",
			timeoutMs: 3000,
		});
		// Either the OOM surfaces as a failed child (isError) or as a step
		// error in an otherwise successful report; both are contained.
		if (alloc.isError) {
			expect((alloc.structured.error as { code: string }).code).toBe(
				"simulation_failed",
			);
		} else {
			expect(resultOf(alloc).ok).toBe(false);
		}
		expect(Date.now() - allocStart).toBeLessThan(8000);
		await healthy(owner.token);

		// A rejection from an async continuation is reported as a step error.
		const asyncThrow = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Async { constructor(_c, env) { this.env = env; } async onDeviceConnect() { await new Promise((_r, reject) => setTimeout(() => reject(new Error("kaboom")), 0)); } }',
			entrypoint: "Async",
			steps: [{ connect: true }],
			timeoutMs: 3000,
		});
		const asyncResult = resultOf(asyncThrow);
		expect(asyncResult.ok).toBe(false);
		expect((asyncResult.errors as { message: string }[])[0].message).toContain(
			"kaboom",
		);
		await healthy(owner.token);

		// An uncaught timer callback must not escape the child process: the
		// request finishes and the server keeps answering either way.
		await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Uncaught { constructor(_c, env) { this.env = env; } async onDeviceConnect() { setTimeout(() => { throw new Error("kaboom"); }, 0); await new Promise((r) => setTimeout(r, 100)); } }',
			entrypoint: "Uncaught",
			steps: [{ connect: true }],
			timeoutMs: 3000,
		});
		await healthy(owner.token);

		const flood = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Flood { constructor(_c, env) { this.env = env; } async onDeviceConnect() { for (let i = 0; i < 5000; i++) console.log("line " + i); } }',
			entrypoint: "Flood",
			steps: [{ connect: true }],
		});
		const floodResult = resultOf(flood);
		expect(floodResult.logs as unknown[]).toHaveLength(200);
		expect((floodResult.truncated as { logs: boolean }).logs).toBe(true);

		const fetchAttempt = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Net { constructor(_c, env) { this.env = env; } async onDeviceConnect() { await fetch("http://example.com"); } }',
			entrypoint: "Net",
			steps: [{ connect: true }],
		});
		const fetchResult = resultOf(fetchAttempt);
		expect(fetchResult.ok).toBe(false);
		expect((fetchResult.errors as { message: string }[])[0].message).toContain(
			"fetch is disabled",
		);
		await healthy(owner.token);
	});
});

describe("simulation concurrency slots", () => {
	test("caps concurrent simulations and releases cleanly", () => {
		resetSimulationSlots();
		for (let i = 0; i < MAX_CONCURRENT_SIMULATIONS; i++) {
			expect(acquireSimulationSlot()).toBe(true);
		}
		expect(acquireSimulationSlot()).toBe(false);
		expect(activeSimulations()).toBe(MAX_CONCURRENT_SIMULATIONS);
		releaseSimulationSlot();
		expect(acquireSimulationSlot()).toBe(true);
		resetSimulationSlots();
	});
});
