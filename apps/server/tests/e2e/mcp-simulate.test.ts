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
const SIM_SECRET_MARKER = `SIM_SECRET_${crypto.randomUUID()}`;
// A real host process whose environment carries the marker. /proc/<pid>/environ
// reflects the *initial* env, so mutating process.env at runtime would not be
// visible; this process makes the positive control meaningful.
let markerProcess: ReturnType<typeof Bun.spawn> | undefined;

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

/** Script shared by the sandbox confidentiality test and its unsafe control. */
function sandboxProbe(dataDir: string, port: number): string {
	return `export class Probe {
		constructor(_c, env) { this.env = env; }
		async onDeviceConnect() {
			const fs = await import("node:fs");
			const net = await import("node:net");
			const report = {};
			const scanEnviron = () => {
				let found = false;
				for (const pid of fs.readdirSync("/proc")) {
					if (!/^\\d+$/.test(pid)) continue;
					try {
						const text = fs.readFileSync("/proc/" + pid + "/environ", "utf-8");
						if (text.includes(${JSON.stringify(SIM_SECRET_MARKER)})) found = true;
					} catch {}
				}
				return found;
			};
			report.parentEnvironLeak = scanEnviron();
			try { fs.readFileSync("/etc/passwd"); report.hostPasswd = true; } catch { report.hostPasswd = false; }
			try { fs.readFileSync(${JSON.stringify(dataDir + "/devicesdk.sqlite")}); report.dataDirSqlite = true; } catch { report.dataDirSqlite = false; }
			try { fs.readFileSync(${JSON.stringify(dataDir + "/.api-token-secret")}); report.dataDirSecret = true; } catch { report.dataDirSecret = false; }
			report.srvVisible = fs.existsSync("/srv");
			const socket = await new Promise((resolve) => {
				const s = net.connect(${JSON.stringify(Number(port))}, "127.0.0.1");
				s.on("connect", () => { s.destroy(); resolve("connected"); });
				s.on("error", () => resolve("blocked"));
				setTimeout(() => { s.destroy(); resolve("timeout"); }, 400);
			});
			report.loopback = socket;
			try { fs.writeFileSync("/tmp/probe.txt", "ok"); report.tmpWrite = fs.readFileSync("/tmp/probe.txt", "utf-8"); } catch (e) { report.tmpWrite = String(e); }
			try { fs.writeFileSync(${JSON.stringify(dataDir + "/sim-escape.txt")}, "x"); report.dataDirWrite = true; } catch { report.dataDirWrite = false; }
			try {
				const cp = await import("node:child_process");
				report.canSpawnDetached = await new Promise((resolve) => {
					const child = cp.spawn("/bin/sleep", ["5"], { detached: true });
					child.unref();
					child.once("error", () => resolve(false));
					setTimeout(() => resolve(true), 100);
				});
			} catch { report.canSpawnDetached = false; }
			report.procCount = fs.readdirSync("/proc").filter((pid) => /^\\d+$/.test(pid)).length;
			console.log("SANDBOX_REPORT " + JSON.stringify(report));
		}
	}`;
}

function parseProbeReport(
	logs: { message: string }[],
): Record<string, unknown> {
	const line = logs.find((entry) => entry.message.includes("SANDBOX_REPORT "));
	expect(line).toBeDefined();
	const parsed = JSON.parse(line?.message ?? "[]") as string[];
	const text = Array.isArray(parsed)
		? String(parsed[0])
		: String(line?.message);
	return JSON.parse(text.slice("SANDBOX_REPORT ".length)) as Record<
		string,
		unknown
	>;
}

beforeAll(async () => {
	// Functional tests run explicitly in unsafe mode so they do not depend on
	// the CI host having bubblewrap. The sandbox itself is covered separately.
	markerProcess = Bun.spawn(["sleep", "120"], {
		env: { ...process.env, DEVICESDK_SIM_LEAK_MARKER: SIM_SECRET_MARKER },
		stdout: "ignore",
		stderr: "ignore",
	});
	srv = await TestServer.start({ SIMULATE_SANDBOX: "unsafe" });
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
	markerProcess?.kill("SIGKILL");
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
				(line) => line.level === "log" && line.message.includes("connected"),
			),
		).toBe(true);
		expect(result.errors).toEqual([]);
	});

	test("runs a TypeScript script that imports the core package", async () => {
		const outcome = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: `import { DeviceEntrypoint } from "@devicesdk/core";
export class Typed extends DeviceEntrypoint {
	async double(value: number): Promise<number> {
		console.log("typed " + value * 2);
		return value * 2;
	}
}`,
			steps: [{ call: { method: "double", args: [21] } }],
		});
		expect(outcome.isError).toBe(false);
		expect(JSON.stringify(outcome.structured)).toContain("typed 42");
	});

	test("pretend devices answer, and the result has the calls", async () => {
		const outcome = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script: `import { DeviceEntrypoint } from "@devicesdk/core";
export class Sim extends DeviceEntrypoint {
	async go() {
		console.log("lamp " + (await this.env.DEVICES.lamp.isOn(1)));
	}
}`,
			steps: [{ call: "go" }],
			devices: { lamp: { isOn: true } },
		});
		expect(outcome.isError).toBe(false);
		const result = resultOf(outcome) as Record<string, unknown>;
		expect(result.calls).toMatchObject([
			{ device: "lamp", method: "isOn", args: [1] },
		]);
		expect(JSON.stringify(result.logs)).toContain("lamp true");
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

		// Fork bomb: the child may start processes (unsafe mode) but ulimit -u
		// (per uid) and the cgroup TasksMax bound it; the server stays healthy.
		const forkStart = Date.now();
		const forkBomb = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Fork { constructor(_c, env) { this.env = env; } async onDeviceConnect() { const cp = await import("node:child_process"); const kids = []; for (let i = 0; i < 200; i++) { try { kids.push(cp.spawn("/bin/true", [], { stdio: "ignore" })); } catch {} } for (const kid of kids) { try { kid.kill("SIGKILL"); } catch {} } } }',
			entrypoint: "Fork",
			steps: [{ connect: true }],
			timeoutMs: 4000,
		});
		expect(forkBomb.isError).toBe(false);
		expect(Date.now() - forkStart).toBeLessThan(6000);
		await healthy(owner.token);

		// Bun.spawn is stubbed in every mode (fork bomb / escape attempt).
		const spawnAttempt = await simulate(owner.token, {
			projectId: "sim",
			deviceId: "dev",
			script:
				'export class Spawn { constructor(_c, env) { this.env = env; } async onDeviceConnect() { Bun.spawn(["sleep", "5"]); } }',
			entrypoint: "Spawn",
			steps: [{ connect: true }],
		});
		const spawnResult = resultOf(spawnAttempt);
		expect(spawnResult.ok).toBe(false);
		expect((spawnResult.errors as { message: string }[])[0].message).toContain(
			"Bun.spawn is disabled",
		);
		await healthy(owner.token);
	});
});

describe("simulation concurrency slots", () => {
	test("caps concurrent simulations globally and per identity", () => {
		resetSimulationSlots();
		expect(acquireSimulationSlot("token:a")).toEqual({ ok: true });
		// Same token cannot take a second slot while one is running.
		expect(acquireSimulationSlot("token:a")).toEqual({
			ok: false,
			scope: "identity",
		});
		expect(acquireSimulationSlot("token:b")).toEqual({ ok: true });
		// Global cap of 2 reached.
		expect(acquireSimulationSlot("token:c")).toEqual({
			ok: false,
			scope: "server",
		});
		expect(activeSimulations()).toBe(MAX_CONCURRENT_SIMULATIONS);
		releaseSimulationSlot("token:a");
		expect(acquireSimulationSlot("token:c")).toEqual({ ok: true });
		resetSimulationSlots();
	});
});

describe("simulation policy", () => {
	test("SIMULATE_SANDBOX=off disables the tool", async () => {
		const off = await TestServer.start({ SIMULATE_SANDBOX: "off" });
		try {
			const user = await off.register({
				email: `sim-off-${crypto.randomUUID()}@example.com`,
			});
			const res = await off.post("/mcp", {
				token: user.token,
				headers: MCP_HEADERS,
				body: toolCall("devicesdk_simulate", {
					projectId: "p",
					deviceId: "d",
					script: SCRIPT,
				}),
			});
			const result = (
				res.body as { result?: { structuredContent?: Record<string, unknown> } }
			).result;
			expect((result?.structuredContent?.error as { code: string }).code).toBe(
				"simulation_disabled",
			);
		} finally {
			await off.stop();
		}
	});

	test("SIMULATE_INLINE=false refuses an inline script but keeps the tool on", async () => {
		const deployedOnly = await TestServer.start({
			SIMULATE_SANDBOX: "unsafe",
			SIMULATE_INLINE: "0",
		});
		try {
			const user = await deployedOnly.register({
				email: `sim-deployed-only-${crypto.randomUUID()}@example.com`,
			});
			await deployedOnly.post("/v1/projects", {
				token: user.token,
				body: { project_slug: "p", name: "P" },
			});
			await deployedOnly.post("/v1/projects/p/devices", {
				token: user.token,
				body: { device_id: "d", name: "D" },
			});
			const res = await deployedOnly.post("/mcp", {
				token: user.token,
				headers: MCP_HEADERS,
				body: toolCall("devicesdk_simulate", {
					projectId: "p",
					deviceId: "d",
					script: SCRIPT,
				}),
			});
			const result = (
				res.body as { result?: { structuredContent?: Record<string, unknown> } }
			).result;
			expect((result?.structuredContent?.error as { code: string }).code).toBe(
				"simulation_inline_disabled",
			);
		} finally {
			await deployedOnly.stop();
		}
	});
});

describe("bubblewrap confidentiality (skipped without a usable sandbox)", () => {
	test.skipIf(process.platform !== "linux")(
		"inline code cannot read server secrets/DATA_DIR, reach loopback or escape /tmp",
		async () => {
			const sandboxed = await TestServer.start({ SIMULATE_SANDBOX: "auto" });
			try {
				const user = await sandboxed.register({
					email: `sim-sandbox-${crypto.randomUUID()}@example.com`,
				});
				await sandboxed.post("/v1/projects", {
					token: user.token,
					body: { project_slug: "sandbox", name: "Sandbox" },
				});
				await sandboxed.post("/v1/projects/sandbox/devices", {
					token: user.token,
					body: { device_id: "dev", name: "Dev" },
				});
				const port = new URL(sandboxed.baseUrl).port;
				const dataDir = sandboxed.services.config.dataDir;
				const probe = sandboxProbe(dataDir, Number(port));

				const res = await sandboxed.post("/mcp", {
					token: user.token,
					headers: MCP_HEADERS,
					body: toolCall("devicesdk_simulate", {
						projectId: "sandbox",
						deviceId: "dev",
						script: probe,
						entrypoint: "Probe",
						steps: [{ connect: true }],
					}),
				});
				const result = (
					res.body as {
						result?: {
							structuredContent?: {
								error?: { code: string };
								result?: Record<string, unknown>;
							};
						};
					}
				).result;
				const error = result?.structuredContent?.error;
				if (error?.code === "simulation_inline_disabled") {
					// No usable sandbox on this host/container: documented fallback.
					console.warn(
						"skipping bubblewrap confidentiality test: inline disabled",
					);
					return;
				}
				expect(result?.structuredContent?.result).toBeDefined();
				const logs = (
					result?.structuredContent?.result as {
						logs: { message: string }[];
					}
				).logs;
				const report = parseProbeReport(logs);
				expect(report.parentEnvironLeak).toBe(false);
				expect(report.hostPasswd).toBe(false);
				expect(report.dataDirSqlite).toBe(false);
				expect(report.dataDirSecret).toBe(false);
				expect(report.srvVisible).toBe(false);
				expect(report.loopback).toBe("blocked");
				expect(report.tmpWrite).toBe("ok");
				expect(report.dataDirWrite).toBe(false);
				expect(report.canSpawnDetached).toBe(false);
				expect(report.procCount).toBeLessThan(10);
			} finally {
				await sandboxed.stop();
			}
		},
	);

	test.skipIf(process.platform !== "linux")(
		"unsafe mode control: the same probe DOES see the server env marker",
		async () => {
			const dataDir = srv.services.config.dataDir;
			const port = new URL(srv.baseUrl).port;
			const outcome = await simulate(owner.token, {
				projectId: "sim",
				deviceId: "dev",
				script: sandboxProbe(dataDir, Number(port)),
				entrypoint: "Probe",
				steps: [{ connect: true }],
			});
			const result = resultOf(outcome);
			const report = parseProbeReport(result.logs as { message: string }[]);
			// Proves the /proc scan (and its regex) works: without a sandbox the
			// child can read the test server's environ, which carries the marker.
			expect(report.parentEnvironLeak).toBe(true);
			expect(report.procCount).toBeGreaterThan(3);
		},
	);
});
