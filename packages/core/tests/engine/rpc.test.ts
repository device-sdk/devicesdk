import { describe, expect, test } from "vitest";
import type { DeviceEngine } from "../../src/engine/engine.js";
import type { EngineBridge, EngineTransport } from "../../src/engine/ports.js";
import {
	type EngineEntrypoint,
	MAX_CALL_DEPTH,
} from "../../src/engine/script.js";
import { BASE, RecordingTransport, scriptClass, setup } from "./helpers.js";

function bridgeFor(engines: Record<string, DeviceEngine>): EngineBridge {
	return async (slug, method, args, depth) => {
		if (depth >= MAX_CALL_DEPTH) {
			throw new Error(
				`Inter-device RPC call depth limit (${MAX_CALL_DEPTH}) exceeded. ` +
					"This usually means devices are calling each other in a cycle.",
			);
		}
		const target = engines[slug];
		if (!target) throw new Error(`Device "${slug}" not found`);
		return target.invokeRemote(method, args, depth + 1);
	};
}

describe("engine RPC", () => {
	test("propagates call depth and stops an A -> B -> A cycle at the limit", async () => {
		const engines: Record<string, DeviceEngine> = {};
		const bridge = bridgeFor(engines);
		const aScript = scriptClass({
			async cycle(this: {
				env: { DEVICES: Record<string, { cycle(): Promise<unknown> }> };
			}) {
				return await this.env.DEVICES.b.cycle();
			},
		});
		const bScript = scriptClass({
			async cycle(this: {
				env: { DEVICES: Record<string, { cycle(): Promise<unknown> }> };
			}) {
				return await this.env.DEVICES.a.cycle();
			},
		});
		engines.a = setup(aScript, { bridge }).engine;
		engines.b = setup(bScript, { bridge }).engine;
		await expect(engines.a.call("cycle")).rejects.toThrow(/depth limit/);
	});

	test("keeps `this` real so #private fields work over RPC", async () => {
		const engines: Record<string, DeviceEngine> = {};
		const bridge = bridgeFor(engines);
		class PrivateScript {
			env: unknown;
			#secret = 42;
			constructor(_ctx: object, env: unknown) {
				this.env = env;
			}
			async reveal(): Promise<number> {
				return this.#secret;
			}
			async revealOther(): Promise<unknown> {
				const devices = (
					this.env as {
						DEVICES: Record<string, { reveal(): Promise<unknown> }>;
					}
				).DEVICES;
				return await devices.other.reveal();
			}
		}
		engines.other = setup(PrivateScript as unknown as EngineEntrypoint, {
			bridge,
		}).engine;
		engines.main = setup(PrivateScript as unknown as EngineEntrypoint, {
			bridge,
		}).engine;
		await expect(engines.main.call("reveal")).resolves.toBe(42);
		await expect(engines.main.call("revealOther")).resolves.toBe(42);
	});

	test("event handlers enqueued from an RPC method start at depth 0", async () => {
		const depths: number[] = [];
		let engineRef: DeviceEngine | undefined;
		const bridge: EngineBridge = async (_slug, _method, _args, depth) => {
			depths.push(depth);
			return null;
		};
		const transport: EngineTransport = {
			send() {
				engineRef?.receive({ id: "evt", type: "custom", payload: {} } as never);
			},
		};
		const script = scriptClass({
			async trigger(this: {
				env: { DEVICE: { sendCommand(c: unknown): Promise<void> } };
			}) {
				await this.env.DEVICE.sendCommand({ type: "reboot", payload: {} });
			},
			async onMessage(this: {
				env: { DEVICES: Record<string, { probe(): Promise<unknown> }> };
			}) {
				await this.env.DEVICES.other.probe();
			},
		});
		const { engine } = setup(script, { bridge, transport });
		engineRef = engine;
		await engine.connect();
		await engine.invokeRemote("trigger", [], 2);
		await engine.flush();
		expect(depths).toEqual([0]);
	});

	test("Promise.all inside a method keeps the call depth", async () => {
		const depths: number[] = [];
		const bridge: EngineBridge = async (_slug, _method, _args, depth) => {
			depths.push(depth);
			return null;
		};
		const script = scriptClass({
			async fan(this: {
				env: { DEVICES: Record<string, { probe(): Promise<unknown> }> };
			}) {
				await Promise.all([
					this.env.DEVICES.other.probe(),
					this.env.DEVICES.other.probe(),
				]);
			},
		});
		const { engine } = setup(script, { bridge });
		await engine.invokeRemote("fan", [], 1);
		expect(depths).toEqual([1, 1]);
	});

	test("detached user timers keep the depth of the dispatch (documented)", async () => {
		const depths: number[] = [];
		const bridge: EngineBridge = async (_slug, _method, _args, depth) => {
			depths.push(depth);
			return null;
		};
		const script = scriptClass({
			start(this: {
				env: { DEVICES: Record<string, { probe(): Promise<unknown> }> };
			}) {
				setTimeout(() => {
					void this.env.DEVICES.other.probe();
				}, 0);
			},
		});
		const { engine } = setup(script, { bridge });
		await engine.invokeRemote("start", [], 2);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(depths).toEqual([2]);
	});

	test("blocks lifecycle methods and unknown methods", async () => {
		const { engine } = setup(scriptClass({}));
		await expect(engine.call("onMessage")).rejects.toThrow(
			/Cannot call "onMessage" remotely/,
		);
		await expect(engine.call("missing")).rejects.toThrow(/not found/);
	});
});

describe("engine KV", () => {
	test("rejects reserved keys, enforces limits and deletes idempotently", async () => {
		const { engine } = setup(scriptClass({}));
		await engine.connect();
		const kv = engine.device.kv;
		await expect(kv.put("__internal:x", 1)).rejects.toThrow(/reserved/);
		await expect(kv.get("__internal:x")).rejects.toThrow(/reserved/);
		await expect(kv.delete("__internal:x")).resolves.toBe(false);
		await expect(kv.put("k".repeat(129), 1)).rejects.toThrow(/128 characters/);
		await expect(kv.put("big", "x".repeat(64 * 1024))).rejects.toThrow(
			/65536 bytes/,
		);
		await kv.put("answer", 42);
		await expect(kv.get("answer")).resolves.toBe(42);
		await expect(kv.delete("answer")).resolves.toBe(true);
		await expect(kv.delete("answer")).resolves.toBe(false);
	});

	test("disposed engines stop serving KV", async () => {
		const { engine } = setup(scriptClass({}));
		await engine.connect();
		await engine.device.kv.put("a", 1);
		engine.dispose();
		await expect(engine.device.kv.get("a")).resolves.toBeUndefined();
		await expect(engine.device.kv.delete("a")).resolves.toBe(false);
		await expect(engine.device.kv.put("b", 2)).resolves.toBeUndefined();
	});
});

describe("engine lifecycle", () => {
	test("dispose rejects pending commands and stops future dispatch", async () => {
		const transport = new RecordingTransport();
		const { engine } = setup(scriptClass({}), { transport });
		await engine.connect();
		const wait = engine.device.sendCommandAndWait({
			type: "get_temperature",
			payload: {},
		});
		engine.dispose("device deleted");
		await expect(wait).rejects.toThrow(/device deleted/);
		await expect(
			engine.deliverMessage({ type: "x" } as never),
		).resolves.toBeUndefined();
		await expect(
			engine.device.sendCommand({ type: "reboot", payload: {} }),
		).rejects.toThrow(/device deleted/);
		await expect(engine.nextCronFireAt()).resolves.toBeNull();
		await expect(engine.call("anything")).rejects.toThrow(/device deleted/);
	});

	test("usage hooks receive command, message and cron deltas", async () => {
		const usage: Array<Record<string, number>> = [];
		const { engine } = setup(
			scriptClass({
				crons: { tick: "* * * * *" },
				async onCron() {},
			}),
			{
				hooks: {
					onUsage: (delta) => usage.push(delta as Record<string, number>),
				},
			},
		);
		await engine.connect();
		await engine.device.sendCommand({ type: "reboot", payload: {} });
		engine.receive({
			id: "msg-1",
			type: "command_ack",
			payload: {},
		} as never);
		await engine.tick(BASE + 60_000);
		expect(usage).toEqual([
			{ messagesOut: 1 },
			{ messagesIn: 1 },
			{ cronFires: 1 },
		]);
	});
});
