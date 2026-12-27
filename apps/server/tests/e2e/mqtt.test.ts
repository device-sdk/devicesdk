import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { DEVICE_COMMAND_TYPES, DEVICE_PROTOCOL_VERSION } from "@devicesdk/core";
import mqtt, { type MqttClient } from "mqtt";
import { createLogger } from "../../src/foundation/logger";
import { DeviceTransports } from "../../src/runtime/transports";
import { DeviceSim, TestServer } from "../harness";

type Frame = { id?: string; type: string; payload?: Record<string, unknown> };

const SCRIPT = `export class Entry {
	async onDeviceConnect() { console.log("connected"); }
	async onMessage(message) {
		if (message.type === "gpio_state_changed") this.env.DEVICE.emitState("pin", message.payload.pin);
	}
	constructor(ctx, env) { this.env = env; }
}`;

let srv: TestServer;
let transports: DeviceTransports;
let port: number;

/** A port that nobody uses now. */
function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const probe = net.createServer().listen(0, () => {
			const { port } = probe.address() as net.AddressInfo;
			probe.close(() => resolve(port));
		});
	});
}

beforeAll(async () => {
	port = await freePort();
	srv = await TestServer.start({
		MQTT_ENABLED: "1",
		MQTT_PORT: String(port),
	});
	const { config } = srv.services;
	mkdirSync(config.pluginsDir, { recursive: true });
	writeFileSync(
		join(config.pluginsDir, "echo.js"),
		`export default { name: "echo", start: async (host) => {
			globalThis.echoTransport = host;
			return { stop: async () => { globalThis.echoTransport = null; } };
		} };`,
	);
	writeFileSync(join(config.pluginsDir, "broken.js"), "export default 1;");
	transports = new DeviceTransports(srv.services, createLogger(config));
	await transports.start(null);
});

afterAll(async () => {
	await transports.stop();
	await srv.stop();
});

let count = 0;
async function board(withScript = true) {
	const project = `mq${++count}`;
	const s = await srv.scaffold({ projectSlug: project, deviceSlug: "dev" });
	const path = `/v1/projects/${project}/devices/dev`;
	if (withScript) {
		const uploaded = await srv.request("PUT", `${path}/script`, {
			token: s.auth.token,
			body: { script: SCRIPT, entrypoint: "Entry" },
		});
		expect(uploaded.status).toBe(201);
	}
	const issued = await srv.post(`${path}/token`, { token: s.auth.token });
	const { token } = (issued.body as { result: { token: string } }).result;
	return { ...s, path, id: `${project}/dev`, deviceToken: token };
}

/** Connects like the firmware: log in, subscribe, handshake. */
class MqttBoard {
	readonly frames: Frame[] = [];
	readonly closed: Promise<void>;
	constructor(
		readonly client: MqttClient,
		private readonly id: string,
	) {
		client.on("message", (_topic, payload) =>
			this.frames.push(JSON.parse(payload.toString())),
		);
		this.closed = new Promise((resolve) =>
			client.once("close", () => resolve()),
		);
	}

	static login(id: string, password: string, clientId = id) {
		return new Promise<MqttBoard>((resolve, reject) => {
			const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, {
				clientId,
				username: id,
				password,
				reconnectPeriod: 0,
			});
			client.once("connect", () => resolve(new MqttBoard(client, id)));
			client.once("error", reject);
		});
	}

	static async open(id: string, password: string) {
		const self = await MqttBoard.login(id, password);
		await self.client.subscribeAsync(`devicesdk/${id}/down`);
		self.send({
			type: "device_connected",
			payload: {
				protocol: DEVICE_PROTOCOL_VERSION,
				firmware_version: "1.1.0",
				device_type: "esp32c61",
				capabilities: [...DEVICE_COMMAND_TYPES],
				limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
			},
		});
		return self;
	}

	send(frame: Frame) {
		this.client.publish(`devicesdk/${this.id}/up`, JSON.stringify(frame));
	}

	async next(type: string): Promise<Frame> {
		return until(() => this.frames.find((frame) => frame.type === type));
	}
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>) {
	for (let i = 0; i < 200; i++) {
		const value = await read();
		if (value) return value;
		await Bun.sleep(25);
	}
	throw new Error("timed out");
}

const status = async (b: Awaited<ReturnType<typeof board>>) =>
	(
		(await srv.get(`${b.path}/status`, { token: b.auth.token })).body as {
			result: {
				connected: boolean;
				firmware_version: string | null;
				transport: string | null;
			};
		}
	).result;

describe("devices on MQTT", () => {
	test("a board connects, runs a command and sends events to the script", async () => {
		const b = await board();
		const device = await MqttBoard.open(b.id, b.deviceToken);
		await until(async () => (await status(b)).firmware_version === "1.1.0");
		expect((await status(b)).transport).toBe("mqtt");

		const call = srv.post(`${b.path}/command`, {
			token: b.auth.token,
			body: { type: "get_pin_state", payload: { pin: 4, mode: "digital" } },
		});
		const command = await device.next("get_pin_state");
		expect(command.payload).toMatchObject({ pin: 4 });
		device.send({
			id: command.id,
			type: "pin_state_update",
			payload: { pin: 4, value: 1 },
		});
		expect((await call).status).toBe(200);

		device.send({
			type: "gpio_state_changed",
			payload: { pin: 7, state: "high" },
		});
		await until(async () => {
			const res = await srv.get(`${b.path}/state`, { token: b.auth.token });
			return res.text.includes('"pin"');
		});

		device.client.end();
		await until(async () => !(await status(b)).connected);
	});

	test("the profile says which port the boards use", async () => {
		const { token } = await srv.register();
		const me = await srv.get("/v1/user/me", { token });
		expect(
			(me.body as { result: { server: unknown } }).result.server,
		).toMatchObject({
			mqtt_port: port,
		});
	});

	test("refuses a wrong token, another device and a device without a script", async () => {
		const a = await board();
		const other = await board();
		const empty = await board(false);
		const refused = async (...args: Parameters<typeof MqttBoard.login>) =>
			MqttBoard.login(...args).then(
				() => null,
				(error: { code: number }) => error.code,
			);
		expect(await refused(a.id, "wrong")).toBe(5);
		expect(await refused(other.id, a.deviceToken)).toBe(5);
		// The client id decides whose connection is replaced.
		expect(await refused(a.id, a.deviceToken, other.id)).toBe(5);
		// An account token is not enough: only the token of the device.
		expect(await refused(a.id, a.auth.token)).toBe(5);
		expect(await refused("nothing", a.deviceToken)).toBe(5);
		expect(await refused(empty.id, empty.deviceToken)).toBe(3);
	});

	test("a board only has its own topics", async () => {
		const a = await board();
		const other = await board();
		const device = await MqttBoard.open(a.id, a.deviceToken);
		for (const topic of [`devicesdk/${other.id}/down`, "#", "$SYS/#"]) {
			const refused = await device.client.subscribeAsync(topic).then(
				(grants) => grants[0]?.qos === 128,
				() => true,
			);
			expect(refused).toBe(true);
		}
		device.client.publish(`devicesdk/${other.id}/up`, "{}");
		await device.closed;
	});

	test("a message over the limit closes the connection", async () => {
		const b = await board();
		const device = await MqttBoard.open(b.id, b.deviceToken);
		device.client.publish(`devicesdk/${b.id}/up`, Buffer.alloc(100_000, 32));
		await device.closed;
		await until(async () => !(await status(b)).connected);
	});

	test("one connection for each device, also between MQTT and WebSocket", async () => {
		const b = await board();
		const first = await MqttBoard.open(b.id, b.deviceToken);
		const second = await MqttBoard.open(b.id, b.deviceToken);
		await first.closed;
		expect((await status(b)).connected).toBe(true);

		const ws = await DeviceSim.open(
			srv.deviceWsUrl(b.projectSlug, "dev"),
			b.deviceToken,
		);
		ws.sendConnected();
		await second.closed;
		expect((await status(b)).transport).toBe("websocket");
		await ws.close();
	});

	test("a new token closes the connection of the old one", async () => {
		const b = await board();
		const device = await MqttBoard.open(b.id, b.deviceToken);
		await until(async () => (await status(b)).connected);
		await srv.post(`${b.path}/token`, { token: b.auth.token });
		await device.closed;
	});

	test("loads plugins from the plugins folder; a broken one is skipped", async () => {
		const b = await board();
		type Host = Parameters<
			import("@devicesdk/core").TransportPlugin["start"]
		>[0];
		const host = (globalThis as { echoTransport?: Host }).echoTransport as Host;
		const session = await host.authenticate({
			projectSlug: b.projectSlug,
			deviceSlug: "dev",
			token: b.deviceToken,
		});
		if (typeof session === "string") throw new Error(session);
		const connection = { send: () => {}, close: () => {} };
		expect(session.open(connection)).toBe(true);
		expect((await status(b)).connected).toBe(true);
		session.close(connection, "done");
		expect((await status(b)).connected).toBe(false);
	});
});
