import { describe, expect, test } from "vitest";
import {
	createHarness,
	type DeviceHarness,
	HarnessTimeoutError,
	MAX_CALL_DEPTH,
} from "../../src/harness/harness";
import { executeHarnessStep } from "../../src/harness/steps";
import { runHarnessScenario } from "../../src/harness/steps.js";
import {
	defineScenario,
	type HarnessEntrypoint,
} from "../../src/harness/types";

/** Device script used by most tests. Methods live on the prototype so RPC works. */
class DemoScript {
	env: any;
	crons = { tick: "*/5 * * * *", hourly: "0 * * * *" };

	constructor(_ctx: unknown, env: unknown) {
		this.env = env;
	}

	async onDeviceConnect() {
		console.log("connected");
		await this.env.DEVICE.setGpioState(99, "high");
		const boots = (await this.env.DEVICE.kv.get("boots")) ?? 0;
		await this.env.DEVICE.kv.put("boots", boots + 1);
	}

	async onDeviceDisconnect() {
		console.log("disconnected");
	}

	async onMessage(message: any) {
		if (message.type === "temperature_result") {
			await this.env.DEVICE.kv.put("last_temp", message.payload.celsius);
			await this.env.DEVICE.emitState("temp", message.payload.celsius);
			await this.env.DEVICE.setGpioState(1, "low");
		}
	}

	async onCron(name: string) {
		console.log(`cron ${name}`);
		await this.env.DEVICE.getTemperature();
		await this.env.DEVICE.emitState("cron", name);
	}

	async ping() {
		return "pong";
	}

	async double(value: number) {
		return value * 2;
	}

	async readSensor() {
		const r = await this.env.DEVICE.i2cRead(0, "0x76", 2);
		return (r.payload as { data: string[] }).data;
	}

	async readTemperature() {
		await this.env.DEVICE.getTemperature();
	}

	async writeInternal() {
		await this.env.DEVICE.kv.put("__internal:secret", 1);
	}

	async failMessage() {
		throw new Error("message boom");
	}

	async failCron(name: string) {
		throw new Error(`cron boom ${name}`);
	}

	async delayed(value: number, ms: number) {
		await new Promise((resolve) => setTimeout(resolve, ms));
		this.order.push(value);
	}

	order: number[] = [];

	async invalidPin() {
		await this.env.DEVICE.setGpioState(100, "high");
	}

	async invalidDuty() {
		await this.env.DEVICE.setPwmState(1, 1000, 50);
	}

	async readVar(key: string) {
		return this.env.VARS.get(key);
	}

	async allVars() {
		return this.env.VARS.getAll();
	}

	async hang() {
		await new Promise(() => {});
	}
}

function harness(
	options: Parameters<typeof createHarness>[0] = {},
): Promise<DeviceHarness> {
	return createHarness({
		entrypoint: DemoScript as unknown as HarnessEntrypoint,
		name: "demo",
		now: Date.UTC(2026, 0, 1, 0, 0, 0),
		...options,
	});
}

describe("createHarness", () => {
	test("loads a class from a data-URL bundle and reports export errors", async () => {
		const source = `export class Bundled {
			constructor(ctx, env) { this.env = env; }
			async ping() { return "from-bundle"; }
		}`;
		const h = await createHarness({
			bundle: `data:text/javascript,${encodeURIComponent(source)}`,
			className: "Bundled",
			name: "bundled",
		});
		await expect(h.call("ping")).resolves.toBe("from-bundle");

		await expect(
			createHarness({
				bundle: `data:text/javascript,${encodeURIComponent(source)}`,
				className: "Nope",
			}),
		).rejects.toThrow(/does not export class "Nope"/);
	});

	test("connect records commands, logs and KV", async () => {
		const h = await harness();
		await h.connect();

		expect(h.connected).toBe(true);
		expect(h.commands).toHaveLength(1);
		expect(h.commands[0]).toMatchObject({
			type: "set_gpio_state",
			payload: { pin: 99, state: "high" },
		});
		expect(typeof h.commands[0].at).toBe("number");
		// Same serialization as the server: JSON.stringify(args).
		expect(h.logs.map((l) => [l.level, l.message])).toContainEqual([
			"log",
			JSON.stringify(["connected"]),
		]);
		expect(h.kv).toEqual({ boots: 1 });
		expect(await h.call("ping")).toBe("pong");
		expect(await h.call("double", [21])).toBe(42);
	});

	test("message drives KV/state and default command responses", async () => {
		const h = await harness();
		await h.connect();
		await h.message({
			type: "temperature_result",
			payload: { celsius: 21.5 },
		});

		expect(h.kv.last_temp).toBe(21.5);
		expect(h.state.at(-1)).toMatchObject({
			entityId: "temp",
			value: 21.5,
		});
		expect(h.commands.at(-1)).toMatchObject({
			type: "set_gpio_state",
			payload: { pin: 1, state: "low" },
		});
	});

	test("i2c_read default returns one byte per requested byte", async () => {
		const h = await harness();
		await h.connect();
		await expect(h.call("readSensor")).resolves.toEqual(["0x00", "0x00"]);
		expect(h.commands.at(-1)).toMatchObject({
			type: "i2c_read",
			payload: { bus: 0, address: "0x76", bytes_to_read: 2 },
		});
	});

	test("capabilities gate unsupported commands with command_not_supported", async () => {
		const h = await harness({ capabilities: ["set_gpio_state"] });
		await h.connect();
		await expect(h.call("readTemperature")).rejects.toMatchObject({
			code: "command_not_supported",
		});
	});

	test("programmable errors and timeouts reject the pending call", async () => {
		const errored = await harness({
			commandResponses: { get_temperature: { error: "sensor fried" } },
		});
		await errored.connect();
		await expect(errored.call("readTemperature")).rejects.toThrow(
			/Device error: sensor fried/,
		);

		const timedOut = await harness({
			commandResponses: { get_temperature: { timeout: true } },
			commandTimeoutMs: 20,
			stepTimeoutMs: 500,
		});
		await timedOut.connect();
		await expect(timedOut.call("readTemperature")).rejects.toThrow(
			/Timeout: No response from device for command 'get_temperature'/,
		);
	});

	test("a non-settling handler fails with a clear step timeout", async () => {
		const h = await harness({ stepTimeoutMs: 30 });
		await h.connect();
		await expect(h.call("hang")).rejects.toBeInstanceOf(HarnessTimeoutError);
	});

	test("harness applies the same argument validation as the server", async () => {
		const h = await harness();
		await h.connect();
		await expect(h.call("invalidPin")).rejects.toMatchObject({
			code: "invalid_argument",
		});
		await expect(h.call("invalidDuty")).rejects.toMatchObject({
			code: "invalid_argument",
		});
		// Rejected commands never reach the device bus.
		expect(h.commands.some((c) => c.type === "set_pwm_state")).toBe(false);
	});

	test("KV rejects reserved keys and oversized keys", async () => {
		const h = await harness();
		await h.connect();
		await expect(h.call("writeInternal")).rejects.toThrow(
			/reserved for internal use/,
		);
	});

	test("VARS exposes the project snapshot", async () => {
		const h = await harness({ vars: { API_KEY: "abc" } });
		await h.connect();
		await expect(h.call("readVar", ["API_KEY"])).resolves.toBe("abc");
		await expect(h.call("allVars")).resolves.toEqual({ API_KEY: "abc" });
	});

	test("executeHarnessStep drives the shared connect/message/tick/call steps", async () => {
		const h = await harness();
		await executeHarnessStep(h, { connect: true });
		await executeHarnessStep(h, {
			message: { type: "temperature_result", payload: { celsius: 20 } },
		});
		await executeHarnessStep(h, { tick: "*/5 * * * *" });
		await executeHarnessStep(h, { call: { method: "double", args: [4] } });
		await executeHarnessStep(h, { disconnect: true });
		expect(h.connected).toBe(false);
		expect(h.kv.last_temp).toBe(20);
		expect(h.state.map((s) => s.entityId)).toEqual(["temp", "cron"]);
	});
});

describe("cron scheduling", () => {
	test("tick advances the clock and fires due crons once", async () => {
		const h = await harness();
		await h.connect();
		const start = h.now;
		await h.tick("*/5 * * * *");
		expect(h.now).toBe(start + 5 * 60_000);
		expect(h.logs.some((l) => l.message.includes("cron tick"))).toBe(true);
		expect(h.commands.filter((c) => c.type === "get_temperature")).toHaveLength(
			1,
		);
	});

	test("runCron fires a named cron exactly once", async () => {
		const h = await harness();
		await h.connect();
		await h.runCron("hourly");
		expect(
			h.logs.filter((l) => l.message.includes("cron hourly")),
		).toHaveLength(1);
		expect(h.now).toBe(Date.UTC(2026, 0, 1, 1, 0, 0));
	});

	test("a large jump skips missed slots (one fire, not a catch-up)", async () => {
		const h = await harness();
		await h.connect();
		await h.tick(Date.UTC(2026, 0, 1, 1, 2, 0));
		expect(h.logs.filter((l) => l.message.includes("cron tick"))).toHaveLength(
			1,
		);
		expect(
			h.logs.filter((l) => l.message.includes("cron hourly")),
		).toHaveLength(1);
	});

	test("crons do not fire while disconnected", async () => {
		const h = await harness();
		await h.connect();
		await h.disconnect();
		expect(h.connected).toBe(false);
		const before = h.commands.length;
		await h.tick(Date.UTC(2026, 0, 2, 0, 0, 0));
		expect(h.commands).toHaveLength(before);
	});

	test("invalid cron expressions are skipped with a warning", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				crons = { bad: "not a cron", ok: "* * * * *" };
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async onCron() {}
			} as unknown as HarnessEntrypoint,
		});
		await h.connect();
		expect(h.logs.some((l) => l.level === "warn")).toBe(true);
		await h.runCron("ok");
		await expect(h.runCron("bad")).rejects.toThrow(/not scheduled/);
	});
});

describe("inter-device RPC", () => {
	async function makeChain(
		size: number,
		registry: Record<string, DeviceHarness>,
	) {
		const harnesses: DeviceHarness[] = [];
		for (let i = 0; i < size; i++) {
			const slug = `d${i}`;
			const next = i + 1 < size ? `d${i + 1}` : undefined;
			const cls = class {
				env: any;
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async chain(n: number): Promise<unknown> {
					if (n === 0) return slug;
					return await this.env.DEVICES[next as string].chain(n - 1);
				}
			};
			const h = await createHarness({
				entrypoint: cls as unknown as HarnessEntrypoint,
				devices: registry,
				name: slug,
			});
			harnesses.push(h);
			registry[slug] = h;
		}
		return harnesses;
	}

	test(`allows ${MAX_CALL_DEPTH} hops and rejects deeper cycles`, async () => {
		const registry: Record<string, DeviceHarness> = {};
		const [a] = await makeChain(4, registry);
		expect(await a.call("chain", [3])).toBe("d3");

		const deeper: Record<string, DeviceHarness> = {};
		const [b] = await makeChain(5, deeper);
		await expect(b.call("chain", [4])).rejects.toThrow(/depth limit/);
	});

	test("blocked methods and unknown methods are not callable", async () => {
		const registry: Record<string, DeviceHarness> = {};
		const [a] = await makeChain(2, registry);
		await expect(a.call("onMessage", [{}])).rejects.toThrow(
			/Cannot call "onMessage" remotely/,
		);
		await expect(a.call("missing")).rejects.toThrow(/not found/);
	});

	test("RPC to an unregistered device rejects clearly", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async go() {
					return await this.env.DEVICES.ghost.ping();
				}
			} as unknown as HarnessEntrypoint,
			devices: {},
		});
		await expect(h.call("go")).rejects.toThrow(
			/Device "ghost" not found in project/,
		);
	});

	test("a scenario has pretend devices and checks the calls", async () => {
		const run = async (args: unknown[]) => {
			const h = await createHarness({
				entrypoint: class {
					env: any;
					constructor(_c: unknown, env: unknown) {
						this.env = env;
					}
					async go() {
						const on = await this.env.DEVICES.lamp.isOn("a");
						await this.env.DEVICE.emitState("on", on);
					}
				} as unknown as HarnessEntrypoint,
				devices: { lamp: { isOn: true } },
			});
			return runHarnessScenario(h, {
				steps: [
					{
						call: "go",
						expect: {
							calls: [{ device: "lamp", method: "isOn", args }],
							state: { on: true },
						},
					},
				],
			});
		};
		expect((await run(["a"])).errors).toEqual([]);
		expect((await run(["b"])).errors[0].message).toContain("expected args");
	});

	test("lifecycle hooks are blocked over RPC", async () => {
		const registry: Record<string, DeviceHarness> = {};
		const [a, b] = await makeChain(2, registry);
		await a.connect();
		await b.connect();
		const target = b as unknown as {
			invokeRemote: (m: string, args: unknown[], d: number) => Promise<unknown>;
		};
		await expect(target.invokeRemote("onDeviceConnect", [], 1)).rejects.toThrow(
			/Cannot call "onDeviceConnect" remotely/,
		);
	});
});

describe("handler errors and FIFO (server parity)", () => {
	test("onMessage errors are recorded, not thrown", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async onMessage() {
					throw new Error("message boom");
				}
			} as unknown as HarnessEntrypoint,
		});
		await h.connect();
		await expect(h.message({ type: "x" })).resolves.toBeUndefined();
		expect(h.errors).toEqual([
			expect.objectContaining({ hook: "onMessage", message: "message boom" }),
		]);
	});

	test("a failing lifecycle hook is recorded and the device stays connected", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async onDeviceConnect() {
					throw new Error("connect boom");
				}
			} as unknown as HarnessEntrypoint,
		});
		await h.connect();
		expect(h.connected).toBe(true);
		expect(h.errors).toEqual([
			expect.objectContaining({
				hook: "onDeviceConnect",
				message: "connect boom",
			}),
		]);
	});

	test("one failing cron does not stop the other due crons", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				crons = { a: "* * * * *", b: "* * * * *" };
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async onCron(name: string) {
					if (name === "a") throw new Error("a failed");
					await this.env.DEVICE.setGpioState(1, "high");
				}
			} as unknown as HarnessEntrypoint,
			now: Date.UTC(2026, 0, 1, 0, 0, 0),
		});
		await h.connect();
		await h.tick("* * * * *");
		expect(h.errors).toEqual([
			expect.objectContaining({
				hook: "onCron",
				name: "a",
				message: "a failed",
			}),
		]);
		expect(h.commands.map((c) => c.type)).toContain("set_gpio_state");
	});

	test("concurrent message() calls are serialized FIFO", async () => {
		const h = await createHarness({
			entrypoint: class {
				env: any;
				order: number[] = [];
				constructor(_c: unknown, env: unknown) {
					this.env = env;
				}
				async onMessage(message: { payload: { id: number; ms: number } }) {
					await new Promise((resolve) =>
						setTimeout(resolve, message.payload.ms),
					);
					this.order.push(message.payload.id);
				}
			} as unknown as HarnessEntrypoint,
		});
		await h.connect();
		await Promise.all([
			h.message({ type: "x", payload: { id: 1, ms: 20 } }),
			h.message({ type: "x", payload: { id: 2, ms: 0 } }),
		]);
		// The second call would finish first without the FIFO chain.
		expect(
			(h as unknown as { instance: { order: number[] } }).instance.order,
		).toEqual([1, 2]);
	});

	test("default command timeout is below the default step timeout", async () => {
		const h = await harness();
		expect(
			(h as unknown as { commandTimeoutMs: number }).commandTimeoutMs,
		).toBe(5000);
		expect((h as unknown as { stepTimeoutMs: number }).stepTimeoutMs).toBe(
			10_000,
		);
	});
});

describe("scenario helper", () => {
	test("defineScenario is an identity helper", () => {
		const scenario = defineScenario({
			steps: [{ connect: true }, { tick: "*/5 * * * *" }],
		});
		expect(scenario.steps).toHaveLength(2);
	});
});
