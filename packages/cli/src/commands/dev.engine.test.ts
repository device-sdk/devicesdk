import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
	buildDeviceConnectedFrame,
	WS_MAX_PAYLOAD_BYTES,
} from "@devicesdk/core";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
	type BuildDevWorkerOptions,
	buildDevWorkerBundle,
	parseBlockTimeout,
	removeDevFiles,
} from "./dev";
import { DevEngineServer } from "./devServer";

const tempDirs: string[] = [];
const servers: DevEngineServer[] = [];
const sockets: WebSocket[] = [];
const events: Array<{ event: string; data: Record<string, unknown> }> = [];

async function tempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

async function waitFor<T>(
	fn: () => T | undefined | null,
	timeoutMs = 8_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = fn();
		if (value !== undefined && value !== null) return value;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("waitFor timed out");
}

function devicesOptions(
	dir: string,
	entries: Record<string, { className: string; entrypoint: string }>,
): BuildDevWorkerOptions {
	const devices: Record<string, unknown> = {};
	for (const [slug, entry] of Object.entries(entries)) {
		devices[slug] = {
			main: entry.entrypoint,
			className: entry.className,
			entrypoint: entry.className,
			resolvedEntrypoint: entry.entrypoint,
		};
	}
	return {
		tmpDir: path.join(dir, ".devicesdk"),
		devices,
	} as unknown as BuildDevWorkerOptions;
}

function deviceOptions(
	dir: string,
	className: string,
	entrypoint: string,
): BuildDevWorkerOptions {
	return devicesOptions(dir, { demo: { className, entrypoint } });
}

async function startServer(
	assets: string,
	bundle: string,
	devices: string[] = ["demo"],
): Promise<{ server: DevEngineServer; port: number }> {
	const server = new DevEngineServer({
		port: 0,
		assetsDir: assets,
		devices,
		workerBundle: bundle,
		devVars: { MODE: "dev" },
		json: true,
		blockTimeoutMs: 2_000,
		logger: {
			log() {},
			warn(message) {
				events.push({ event: "warning", data: { message } });
			},
			emit(event, data) {
				events.push({ event, data });
			},
		},
	});
	servers.push(server);
	const port = await server.start();
	return { server, port };
}

function connectedFrame(): string {
	return JSON.stringify(
		buildDeviceConnectedFrame({
			id: "init",
			firmwareVersion: "0.4.0-simulator",
			deviceType: "esp32c61",
		}),
	);
}

function openDevice(port: number, deviceId = "demo"): Promise<WebSocket> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${deviceId}`);
		sockets.push(ws);
		ws.once("open", () => {
			ws.send(connectedFrame());
			resolve(ws);
		});
		ws.once("error", reject);
	});
}

afterEach(async () => {
	for (const ws of sockets.splice(0)) ws.close();
	for (const server of servers.splice(0)) await server.close();
	for (const dir of tempDirs.splice(0)) {
		await removeDevFiles(path.join(dir, ".devicesdk"));
		await fs.rm(dir, { recursive: true, force: true });
	}
	events.length = 0;
});

function rawRequest(
	port: number,
	options: { path?: string; host?: string; headers?: Record<string, string> },
): Promise<{ status: number }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port,
				path: options.path ?? "/",
				headers: {
					host: options.host ?? `127.0.0.1:${port}`,
					...options.headers,
				},
			},
			(res) => {
				res.resume();
				res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

function wsStatus(
	port: number,
	origin: string,
	host?: string,
	pathName = "/ws/demo",
): Promise<number> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}${pathName}`, {
			origin,
			headers: host ? { Host: host } : undefined,
		});
		ws.on("unexpected-response", (_req, res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		});
		ws.on("open", () => {
			ws.close();
			resolve(101);
		});
		ws.on("error", (error) => reject(error));
	});
}

describe("dev block timeout", () => {
	it("requires at least three worker heartbeats", () => {
		expect(parseBlockTimeout("1999")).toBeNull();
		expect(parseBlockTimeout("2000")).toBe(2000);
		expect(parseBlockTimeout("abc")).toBeNull();
	});
});

describe("dev engine server", () => {
	it("serves the UI, runs a device script and survives async errors", async () => {
		const dir = await tempDir("dev-engine-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class Demo {
	constructor(_ctx: unknown, env: unknown) { (this as any).env = env; }
	async onDeviceConnect() {
		const mode = await (this as any).env.VARS.get("MODE");
		const response = await fetch("data:text/plain,engine-fetch");
		console.log("hello", mode, await response.text());
		await (this as any).env.DEVICE.setGpioState(99, "high");
		await (this as any).env.DEVICE.emitState("engine_state", 7);
	}
	async onMessage(message: any) {
		if (message.type === "boom") setTimeout(() => { throw new Error("async-boom"); }, 5);
	}
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "Demo", entry),
		);
		const { port } = await startServer(assets, bundle);
		const ws = await openDevice(port);
		const commands: Array<Record<string, unknown>> = [];
		ws.on("message", (data) => {
			const command = JSON.parse(String(data)) as Record<string, unknown>;
			commands.push(command);
			ws.send(
				JSON.stringify({
					id: command.id,
					type: "command_ack",
					payload: { command_type: command.type },
				}),
			);
		});

		await waitFor(() =>
			commands.find((command) => command.type === "set_gpio_state"),
		);
		await waitFor(() => events.find((event) => event.event === "dev_state"));
		await waitFor(() =>
			events.find(
				(event) =>
					event.event === "dev_log" &&
					JSON.stringify(event.data).includes("hello") &&
					JSON.stringify(event.data).includes("engine-fetch"),
			),
		);

		const index = await fetch(`http://127.0.0.1:${port}/`);
		expect(index.status).toBe(200);
		expect(await index.text()).toContain("sim");
		const api = await fetch(`http://127.0.0.1:${port}/api/devices`);
		expect(await api.json()).toEqual({ devices: ["demo"] });

		ws.send(JSON.stringify({ type: "boom", payload: {} }));
		const errorEvent = await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_error" &&
						String(event.data.message).includes("async-boom"),
				),
			4_000,
		);
		expect(errorEvent.data.device).toBe("demo");
		const health = await fetch(`http://127.0.0.1:${port}/health`);
		expect(health.status).toBe(200);
	}, 20_000);

	it("reloads the worker and kills a synchronous loop", async () => {
		const dir = await tempDir("dev-loop-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		const script = (version: string) => `export class Demo {
	constructor(_ctx: unknown, env: unknown) { (this as any).env = env; }
	async onDeviceConnect() { console.log("connected-${version}"); }
	async onMessage(message: any) {
		if (message.type === "loop") while (true) {}
	}
}`;
		await fs.writeFile(entry, script("v1"));
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "Demo", entry),
		);
		const { server, port } = await startServer(assets, bundle);
		const ws = await openDevice(port);
		await waitFor(() =>
			events.find(
				(event) =>
					event.event === "dev_log" &&
					JSON.stringify(event.data).includes("connected-v1"),
			),
		);

		ws.send(JSON.stringify({ type: "loop", payload: {} }));
		await waitFor(
			() => events.find((event) => event.event === "script_blocked"),
			8_000,
		);
		await waitFor(
			() => events.find((event) => event.event === "worker_restart"),
			8_000,
		);
		await waitFor(
			() =>
				events.filter(
					(event) =>
						event.event === "dev_log" &&
						JSON.stringify(event.data).includes("connected-v1"),
				).length >= 2,
			10_000,
		);
		const health = await fetch(`http://127.0.0.1:${port}/health`);
		expect(health.status).toBe(200);

		await fs.writeFile(entry, script("v2"));
		const nextBundle = await buildDevWorkerBundle(
			deviceOptions(dir, "Demo", entry),
		);
		expect(nextBundle).toBe(bundle);
		await server.reloadWorker();
		await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_log" &&
						JSON.stringify(event.data).includes("connected-v2"),
				),
			10_000,
		);

		// A reload requested while another restart is in flight must not be
		// dropped (the second call sets reloadPending).
		const before = events.filter(
			(event) => event.event === "dev_reloaded",
		).length;
		await Promise.all([server.reloadWorker(), server.reloadWorker()]);
		await waitFor(
			() =>
				events.filter((event) => event.event === "dev_reloaded").length >=
				before + 2,
			10_000,
		);
	}, 30_000);

	it("binds loopback and rejects foreign Host/Origin, bad URIs and symlink escapes", async () => {
		const dir = await tempDir("dev-security-");
		const assets = path.join(dir, "assets");
		const outside = path.join(dir, "outside.txt");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		await fs.writeFile(outside, "outside");
		await fs.symlink(outside, path.join(assets, "leak.txt"));
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class Demo {
	constructor(_ctx: unknown, env: unknown) { (this as any).env = env; }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "Demo", entry),
		);
		const { server, port } = await startServer(assets, bundle);
		expect(server.address).toEqual({ address: "127.0.0.1", port });

		expect(await rawRequest(port, { path: "/health" })).toEqual({
			status: 200,
		});
		expect(
			await rawRequest(port, { path: "/health", host: "evil.example" }),
		).toEqual({ status: 421 });
		expect(await rawRequest(port, { path: "/%E0%A4%A" })).toEqual({
			status: 400,
		});
		expect(await rawRequest(port, { path: "/leak.txt" })).toEqual({
			status: 403,
		});

		expect(await wsStatus(port, "http://evil.example")).toBe(403);
		expect(
			await wsStatus(port, `http://127.0.0.1:${port}`, "evil.example"),
		).toBe(421);
		expect(
			await wsStatus(
				port,
				`http://127.0.0.1:${port}`,
				undefined,
				"/ws/%E0%A4%A",
			),
		).toBe(400);
		expect(await wsStatus(port, `http://127.0.0.1:${port}`)).toBe(101);

		const interfaces = os.networkInterfaces();
		const lan = Object.values(interfaces)
			.flat()
			.find(
				(entry): entry is os.NetworkInterfaceInfo =>
					!!entry && entry.family === "IPv4" && !entry.internal,
			);
		if (lan) {
			const reachable = await new Promise<boolean>((resolve) => {
				const socket = net.connect({ host: lan.address, port }, () =>
					resolve(true),
				);
				socket.setTimeout(1_000, () => {
					socket.destroy();
					resolve(false);
				});
				socket.on("error", () => resolve(false));
			});
			expect(reachable).toBe(false);
		}
	}, 20_000);
	it("attributes async errors to the right device and keeps contextless errors global", async () => {
		const dir = await tempDir("dev-attribution-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const script = (
			name: string,
			withGlobal: boolean,
		) => `export class ${name} {
	constructor(_ctx: unknown, env: unknown) { (this as any).env = env; }
	async onMessage(message: any) {
		if (message.type === "async-throw") {
			setTimeout(() => { throw new Error("async-${name}"); }, 5);
		}
		if (message.type === "global-error") {
			(globalThis as any).__devGlobalError = true;
		}
	}
}
${withGlobal ? 'setInterval(() => { if ((globalThis as any).__devGlobalError) throw new Error("global-error"); }, 20);' : ""}`;
		const entryA = path.join(dir, "device-a.ts");
		const entryB = path.join(dir, "device-b.ts");
		await fs.writeFile(entryA, script("DeviceA", false));
		await fs.writeFile(entryB, script("DeviceB", true));
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			devicesOptions(dir, {
				a: { className: "DeviceA", entrypoint: entryA },
				b: { className: "DeviceB", entrypoint: entryB },
			}),
		);
		const { server, port } = await startServer(assets, bundle, ["a", "b"]);
		const wsA = await openDevice(port, "a");
		const wsB = await openDevice(port, "b");
		await new Promise((resolve) => setTimeout(resolve, 300));

		wsA.send(JSON.stringify({ type: "async-throw", payload: {} }));
		const deviceA = await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_error" &&
						String(event.data.message).includes("async-DeviceA"),
				),
			5_000,
		);
		expect(deviceA.data.device).toBe("a");

		wsB.send(JSON.stringify({ type: "global-error", payload: {} }));
		const globalError = await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_error" &&
						String(event.data.message).includes("global-error"),
				),
			5_000,
		);
		expect(globalError.data.device).toBeNull();
		const health = await fetch(`http://127.0.0.1:${port}/health`);
		expect(health.status).toBe(200);
	}, 20_000);
	it("fires UTC crons through the dev worker", async () => {
		const dir = await tempDir("dev-cron-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class CronDemo {
	env: any;
	crons = { tick: "*/5 * * * *" };
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onDeviceConnect() { console.log("cron-ready"); }
	async onCron(name: string) { console.log("cron-fired", name); }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "CronDemo", entry),
		);
		const { server, port } = await startServer(assets, bundle);
		await openDevice(port);
		await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_log" &&
						String(event.data.message).includes("cron-ready"),
				),
			8_000,
		);
		const target = Math.floor(Date.now() / 300_000) * 300_000 + 300_000;
		server.tick(target);
		await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_log" &&
						String(event.data.message).includes("cron-fired") &&
						String(event.data.message).includes("tick"),
				),
			5_000,
		);
	}, 20_000);

	it("rejects incomplete handshakes with the server close code and reflash message", async () => {
		const dir = await tempDir("dev-handshake-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class HandshakeDemo {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onDeviceConnect() { console.log("handshake-connected"); }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "HandshakeDemo", entry),
		);
		const { port } = await startServer(assets, bundle);
		const validPayload = {
			protocol: 1,
			firmware_version: "0.4.0-simulator",
			device_type: "esp32c61",
			capabilities: ["reboot"],
			limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
		};
		const cases: Array<{
			name: string;
			payload: Record<string, unknown>;
			reason: RegExp;
		}> = [
			{
				name: "missing limits",
				payload: {
					protocol: validPayload.protocol,
					firmware_version: validPayload.firmware_version,
					device_type: validPayload.device_type,
					capabilities: validPayload.capabilities,
				},
				reason: /invalid firmware handshake/,
			},
			{
				name: "missing firmware_version",
				payload: {
					protocol: validPayload.protocol,
					device_type: validPayload.device_type,
					capabilities: validPayload.capabilities,
					limits: validPayload.limits,
				},
				reason: /invalid firmware handshake/,
			},
			{
				name: "missing protocol and capabilities",
				payload: { device_type: "esp32c61" },
				reason: /firmware too old/,
			},
			{
				name: "protocol mismatch",
				payload: { ...validPayload, protocol: 99 },
				reason: /protocol mismatch/,
			},
		];

		for (const entryCase of cases) {
			const closed = await new Promise<{ code: number; reason: string }>(
				(resolve, reject) => {
					const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/demo`);
					sockets.push(ws);
					ws.once("open", () => {
						ws.send(
							JSON.stringify({
								type: "device_connected",
								payload: entryCase.payload,
							}),
						);
					});
					ws.once("close", (code, reason) =>
						resolve({ code, reason: reason.toString() }),
					);
					ws.once("error", reject);
				},
			);
			expect(closed.code, entryCase.name).toBe(4400);
			expect(closed.reason, entryCase.name).toMatch(entryCase.reason);
			expect(closed.reason, entryCase.name).toContain("reflash");
		}
		expect(
			events.filter(
				(event) =>
					event.event === "dev_log" &&
					String(event.data.message).includes("handshake-connected"),
			),
		).toEqual([]);
	}, 20_000);

	it("ignores the close of a replaced UI socket", async () => {
		const dir = await tempDir("dev-replace-ws-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class ReplaceDemo {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onDeviceConnect() { console.log("socket-connected"); }
	async onDeviceDisconnect() { console.log("socket-disconnected"); }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "ReplaceDemo", entry),
		);
		const { port } = await startServer(assets, bundle);
		const logs = () =>
			events
				.filter((event) => event.event === "dev_log")
				.map((event) => String(event.data.message));
		const first = await openDevice(port);
		await waitFor(
			() =>
				logs().filter((line) => line.includes("socket-connected")).length >= 1,
			8_000,
		);

		// Replacement socket opens (server closes the old one) but has not sent its
		// handshake yet. The old socket's close must not disconnect the engine.
		const replacement = await new Promise<WebSocket>((resolve, reject) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/demo`);
			sockets.push(ws);
			ws.once("open", () => resolve(ws));
			ws.once("error", reject);
		});
		await new Promise<void>((resolve) => {
			if (first.readyState === WebSocket.CLOSED) return resolve();
			first.once("close", () => resolve());
		});
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(
			logs().filter((line) => line.includes("socket-disconnected")),
		).toEqual([]);

		// The replacement still completes its handshake and reconnects the engine.
		replacement.send(connectedFrame());
		await waitFor(
			() =>
				logs().filter((line) => line.includes("socket-connected")).length >= 2,
			8_000,
		);
	}, 20_000);

	it("keeps KV across UI reconnects but resets it on worker reload", async () => {
		const dir = await tempDir("dev-kv-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class KvDemo {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onDeviceConnect() {
		const n = (await this.env.DEVICE.kv.get("boots")) ?? 0;
		await this.env.DEVICE.kv.put("boots", n + 1);
		console.log("boots", n + 1);
	}
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "KvDemo", entry),
		);
		const { server, port } = await startServer(assets, bundle);
		const ws = await openDevice(port);
		const boots = () =>
			events
				.filter((event) => event.event === "dev_log")
				.map((event) => String(event.data.message));
		await waitFor(
			() => boots().find((line) => line.includes('"boots",1')),
			8_000,
		);
		ws.close();
		await openDevice(port);
		await waitFor(
			() => boots().filter((line) => line.includes('"boots",2')).length >= 1,
			8_000,
		);

		await server.reloadWorker();
		await waitFor(
			() =>
				events.filter((event) => event.event === "dev_reloaded").length >= 1,
			8_000,
		);
		await waitFor(
			() =>
				boots().filter(
					(line) => line.includes('"boots",1') && line.includes("boots"),
				).length >= 2,
			8_000,
		);
	}, 20_000);

	it("enforces the shared WebSocket payload cap without dropping the dev worker", async () => {
		const dir = await tempDir("dev-wslimit-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entry = path.join(dir, "device.ts");
		await fs.writeFile(
			entry,
			`export class LimitDemo {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onDeviceConnect() { console.log("limit-connected"); }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			deviceOptions(dir, "LimitDemo", entry),
		);
		const { port } = await startServer(assets, bundle);
		const logs = () =>
			events
				.filter((event) => event.event === "dev_log")
				.map((event) => String(event.data.message));

		const ws = await new Promise<WebSocket>((resolve, reject) => {
			const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/demo`);
			sockets.push(socket);
			socket.once("open", () => resolve(socket));
			socket.once("error", reject);
			socket.on("error", () => {});
		});
		// Giant extras still fit under the frame cap; the shared parser drops
		// them and accepts the handshake.
		const handshake = JSON.stringify({
			type: "device_connected",
			payload: {
				protocol: 1,
				firmware_version: "0.4.0-simulator",
				device_type: "esp32c61",
				capabilities: ["reboot"],
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					future_big: "L".repeat(10_000),
				},
				telemetry: {
					uptime_ms: 9,
					reset_reason: "power_on",
					future_big: "T".repeat(10_000),
				},
			},
		});
		expect(handshake.length).toBeLessThan(WS_MAX_PAYLOAD_BYTES);
		ws.send(handshake);
		await waitFor(
			() => logs().find((line) => line.includes("limit-connected")),
			8_000,
		);

		const prefix = '{"type":"command_ack","payload":{"pad":"';
		const suffix = '"}}';
		const atLimit =
			prefix +
			"x".repeat(WS_MAX_PAYLOAD_BYTES - prefix.length - suffix.length) +
			suffix;
		expect(atLimit.length).toBe(WS_MAX_PAYLOAD_BYTES);
		ws.send(atLimit);
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(ws.readyState).toBe(WebSocket.OPEN);

		const closed = new Promise<{ code: number; reason: string }>((resolve) => {
			ws.once("close", (code, reason) =>
				resolve({ code, reason: reason.toString() }),
			);
		});
		ws.send("x".repeat(WS_MAX_PAYLOAD_BYTES + 1));
		const closeEvent = await closed;
		// `ws` rejects the oversized frame itself with 1009 (empty reason).
		expect(closeEvent.code).toBe(1009);
		const warning = await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "warning" &&
						String(event.data.message).includes("demo") &&
						String(event.data.message).includes(String(WS_MAX_PAYLOAD_BYTES)),
				),
			2_000,
		);
		expect(warning.data.message).toContain("max payload");

		const health = await fetch(`http://127.0.0.1:${port}/health`);
		expect(health.status).toBe(200);
		const next = await openDevice(port);
		await waitFor(
			() =>
				logs().filter((line) => line.includes("limit-connected")).length >= 2,
			8_000,
		);
		next.close();
	}, 20_000);

	it("supports DEVICES RPC between two project devices", async () => {
		const dir = await tempDir("dev-rpc-");
		const assets = path.join(dir, "assets");
		await fs.mkdir(assets, { recursive: true });
		await fs.writeFile(path.join(assets, "index.html"), "<h1>sim</h1>");
		const entryA = path.join(dir, "device-a.ts");
		const entryB = path.join(dir, "device-b.ts");
		await fs.writeFile(
			entryA,
			`export class RpcA {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async onMessage(message: any) {
		if (message.type !== "rpc") return;
		const value = await this.env.DEVICES.b.ping();
		console.log("rpc-result", value);
	}
}`,
		);
		await fs.writeFile(
			entryB,
			`export class RpcB {
	env: any;
	constructor(_ctx: unknown, env: unknown) { this.env = env; }
	async ping() { return 42; }
}`,
		);
		await fs.mkdir(path.join(dir, ".devicesdk"), { recursive: true });
		const bundle = await buildDevWorkerBundle(
			devicesOptions(dir, {
				a: { className: "RpcA", entrypoint: entryA },
				b: { className: "RpcB", entrypoint: entryB },
			}),
		);
		const { port } = await startServer(assets, bundle, ["a", "b"]);
		const wsA = await openDevice(port, "a");
		await openDevice(port, "b");
		await new Promise((resolve) => setTimeout(resolve, 300));
		wsA.send(JSON.stringify({ type: "rpc", payload: {} }));
		await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_log" &&
						String(event.data.message).includes("rpc-result") &&
						String(event.data.message).includes("42"),
				),
			8_000,
		);
	}, 20_000);
});
