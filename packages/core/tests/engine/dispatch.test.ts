import { describe, expect, test } from "vitest";
import { CRON_STORAGE_KEY } from "../../src/engine/cron.js";
import { BASE, RecordingTransport, scriptClass, setup } from "./helpers.js";

describe("engine dispatch", () => {
	test("serializes messages FIFO", async () => {
		const order: number[] = [];
		const { engine } = setup(
			scriptClass({
				async onMessage(message: { payload: { id: number; ms: number } }) {
					await new Promise((resolve) =>
						setTimeout(resolve, message.payload.ms),
					);
					order.push(message.payload.id);
				},
			}),
		);
		await engine.connect();
		await Promise.all([
			engine.deliverMessage({
				id: "1",
				type: "x",
				payload: { id: 1, ms: 25 },
			} as never),
			engine.deliverMessage({
				id: "2",
				type: "x",
				payload: { id: 2, ms: 0 },
			} as never),
		]);
		expect(order).toEqual([1, 2]);
	});

	test("the text of a uart_data comes from its bytes", async () => {
		const texts: string[] = [];
		const { engine } = setup(
			scriptClass({
				async onMessage(message: { payload: { text: string } }) {
					texts.push(message.payload.text);
				},
			}),
		);
		await engine.connect();
		const message = {
			type: "uart_data",
			payload: { port: 1, data: ["0x32", "0xC2", "0xB0", "0x0D"] },
		} as never;
		await engine.deliverMessage(message);
		engine.receive(message);
		await engine.deliverMessage(message);
		expect(texts).toEqual(["2°", "2°", "2°"]);
	});

	test("persistLog and emitState land in the sink", async () => {
		const { engine, sink } = setup(
			scriptClass({
				async onDeviceConnect(this: {
					env: {
						DEVICE: {
							persistLog(level: string, message: string): Promise<void>;
							emitState(entityId: string, value: unknown): Promise<void>;
						};
					};
				}) {
					await this.env.DEVICE.persistLog("warn", "from-script");
					await this.env.DEVICE.emitState("soil", 42);
				},
			}),
		);
		await engine.connect();
		expect(sink.logs).toEqual([
			expect.objectContaining({ level: "warn", message: "from-script" }),
		]);
		expect(sink.states).toEqual([
			expect.objectContaining({ entityId: "soil", value: 42 }),
		]);
	});

	test("a handler error is recorded and does not break the chain", async () => {
		const { engine, sink } = setup(
			scriptClass({
				async onMessage(message: { type: string }) {
					if (message.type === "boom") throw new Error("handler boom");
				},
			}),
		);
		await engine.connect();
		await engine.deliverMessage({
			id: "1",
			type: "boom",
			payload: {},
		} as never);
		await engine.deliverMessage({ id: "2", type: "ok", payload: {} } as never);
		expect(sink.errors).toEqual([
			expect.objectContaining({ hook: "onMessage", message: "handler boom" }),
		]);
		expect(engine.isConnected).toBe(true);
	});

	test("one failing cron does not stop the other due crons", async () => {
		const fired: string[] = [];
		const { engine, sink } = setup(
			scriptClass({
				crons: { a: "* * * * *", b: "* * * * *" },
				async onCron(name: string) {
					if (name === "a") throw new Error("a failed");
					fired.push(name);
				},
			}),
		);
		await engine.connect();
		await engine.tick(BASE + 60_000);
		expect(fired).toEqual(["b"]);
		expect(sink.errors).toEqual([
			expect.objectContaining({
				hook: "onCron",
				name: "a",
				message: "a failed",
			}),
		]);
	});

	test("missed cron slots are skipped, not caught up", async () => {
		const fired: string[] = [];
		const { engine } = setup(
			scriptClass({
				crons: { tick: "*/5 * * * *" },
				async onCron(name: string) {
					fired.push(name);
				},
			}),
		);
		await engine.connect();
		await engine.tick(BASE + 2 * 3_600_000);
		expect(fired).toEqual(["tick"]);
	});

	test("crons do not fire while disconnected", async () => {
		let fired = 0;
		const { engine } = setup(
			scriptClass({
				crons: { tick: "* * * * *" },
				async onCron() {
					fired++;
				},
			}),
		);
		await engine.connect();
		await engine.disconnect();
		await engine.tick(BASE + 3_600_000);
		expect(fired).toBe(0);
	});

	test("fireDueCrons isolates an invalid expression from valid crons", async () => {
		const fired: string[] = [];
		const { engine, storage, sink } = setup(
			scriptClass({
				crons: { good: "* * * * *", bad: "not a cron" },
				async onCron(name: string) {
					fired.push(name);
				},
			}),
		);
		await engine.connect();
		// Simulate a schedule written by an older deploy: both entries due.
		await storage.putInternal(
			CRON_STORAGE_KEY,
			JSON.stringify({
				good: { cron: "* * * * *", nextFireAt: BASE + 60_000 },
				bad: { cron: "not a cron", nextFireAt: BASE + 60_000 },
			}),
		);
		const due = await engine.fireDueCrons(BASE + 60_000);
		expect(due).toEqual(["good"]);
		expect(fired).toEqual(["good"]);
		expect(
			sink.logs.some((l) => l.level === "warn" && l.message.includes("bad")),
		).toBe(true);
	});

	test("nextCronFireAt reports the earliest persisted fire", async () => {
		const { engine } = setup(
			scriptClass({
				crons: { hourly: "0 * * * *", five: "*/5 * * * *" },
			}),
		);
		await engine.connect();
		expect(await engine.nextCronFireAt()).toBe(BASE + 5 * 60_000);
	});
});

describe("commands", () => {
	test("times out with the real timeout in the message", async () => {
		const { engine } = setup(
			scriptClass({
				async read(this: {
					env: { DEVICE: { getTemperature(): Promise<unknown> } };
				}) {
					return await this.env.DEVICE.getTemperature();
				},
			}),
			{ commandTimeoutMs: 25, transport: new RecordingTransport() },
		);
		await engine.connect();
		const script = engine.scriptInstance as unknown as {
			read(): Promise<unknown>;
		};
		await expect(script.read()).rejects.toThrow(/within 0\.025 seconds/);
	});

	test("caps unsupported commands", async () => {
		const { engine } = setup(
			scriptClass({
				async read(this: {
					env: { DEVICE: { getTemperature(): Promise<unknown> } };
				}) {
					return await this.env.DEVICE.getTemperature();
				},
			}),
			{ capabilities: ["set_gpio_state"] },
		);
		await engine.connect();
		await expect(
			(engine.scriptInstance as never as { read(): Promise<unknown> }).read(),
		).rejects.toMatchObject({
			code: "command_not_supported",
		});
	});

	test("validates payloads before the transport and keeps fire-and-forget", async () => {
		const transport = new RecordingTransport();
		const { engine } = setup(
			scriptClass({
				async write(
					this: {
						env: {
							DEVICE: {
								setGpioState(p: number, s: "high"): Promise<void>;
							};
						};
					},
					pin: number,
				) {
					await this.env.DEVICE.setGpioState(pin, "high");
				},
			}),
			{ transport },
		);
		await engine.connect();
		const script = engine.scriptInstance as unknown as {
			write(pin: number): Promise<void>;
		};
		await expect(script.write(100)).rejects.toMatchObject({
			code: "invalid_argument",
		});
		expect(transport.sent).toHaveLength(0);
		await script.write(99);
		expect(transport.sent).toHaveLength(1);
		expect(transport.sent[0].expectsResponse).toBe(false);
	});
});
