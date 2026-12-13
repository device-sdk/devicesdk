import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
	type BuildDevWorkerOptions,
	buildDevWorkerBundle,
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

function deviceOptions(
	dir: string,
	className: string,
	entrypoint: string,
): BuildDevWorkerOptions {
	return {
		tmpDir: path.join(dir, ".devicesdk"),
		devices: {
			demo: {
				main: entrypoint,
				className,
				entrypoint: className,
				resolvedEntrypoint: entrypoint,
			},
		},
	} as unknown as BuildDevWorkerOptions;
}

async function startServer(
	assets: string,
	bundle: string,
): Promise<{ server: DevEngineServer; port: number }> {
	const server = new DevEngineServer({
		port: 0,
		assetsDir: assets,
		devices: ["demo"],
		workerBundle: bundle,
		devVars: { MODE: "dev" },
		json: true,
		logger: {
			log() {},
			warn() {},
			emit(event, data) {
				events.push({ event, data });
			},
		},
	});
	servers.push(server);
	const port = await server.start();
	return { server, port };
}

function openDevice(port: number): Promise<WebSocket> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/demo`);
		sockets.push(ws);
		ws.once("open", () => {
			ws.send(
				JSON.stringify({
					type: "device_connected",
					payload: {
						protocol: 1,
						firmware_version: "0.4.0-simulator",
						device_type: "esp32c61",
						capabilities: [...DEVICE_COMMAND_TYPES],
					},
				}),
			);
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
		await waitFor(
			() =>
				events.find(
					(event) =>
						event.event === "dev_error" &&
						String(event.data.message).includes("async-boom"),
				),
			4_000,
		);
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
	}, 30_000);
});
