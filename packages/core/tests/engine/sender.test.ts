import { describe, expect, test } from "vitest";
import type { DeviceCommand } from "../../src/commands.js";
import { DEVICE_COMMAND_TYPES } from "../../src/commands.js";
import {
	EngineDeviceSender,
	type SenderHost,
} from "../../src/engine/sender.js";
import { validateDeviceCommandPayload } from "../../src/validation.js";

function makeSender(capabilities: readonly string[] = DEVICE_COMMAND_TYPES): {
	sender: EngineDeviceSender;
	sent: Array<{ command: DeviceCommand; expectsResponse: boolean }>;
} {
	const sent: Array<{ command: DeviceCommand; expectsResponse: boolean }> = [];
	const caps = new Set(capabilities);
	const host: SenderHost = {
		assertSupported(type) {
			if (!caps.has(type)) {
				throw Object.assign(new Error(`command_not_supported: ${type}`), {
					code: "command_not_supported",
				});
			}
		},
		async send(command) {
			host.assertSupported(command.type);
			validateDeviceCommandPayload(command);
			sent.push({
				command: { ...command, id: "cmd" } as DeviceCommand,
				expectsResponse: false,
			});
		},
		async sendAndWait(command) {
			host.assertSupported(command.type);
			validateDeviceCommandPayload(command);
			const full = { ...command, id: "cmd" } as DeviceCommand;
			sent.push({ command: full, expectsResponse: true });
			return { id: "cmd", type: "command_ack", payload: {} } as never;
		},
		kvGet: async () => undefined,
		kvPut: async () => {},
		kvDelete: async () => false,
		persistLog: () => {},
		emitState: () => {},
	};
	return { sender: new EngineDeviceSender(host), sent };
}

describe("engine device sender", () => {
	test("onewire search carries the pin and validates the sensor range", async () => {
		const { sender, sent } = makeSender();
		await sender.onewireSearch(4);
		expect(sent[0].command).toMatchObject({
			type: "onewire_search",
			payload: { pin: 4 },
		});
		expect(sent[0].expectsResponse).toBe(true);
		for (const pin of [-1, 29, 100, 4.5]) {
			await expect(sender.onewireSearch(pin)).rejects.toThrow(/invalid pin/);
		}
		expect(sent).toHaveLength(1);
	});

	test("onewire temperature passes a ROM code and rejects malformed ones", async () => {
		const { sender, sent } = makeSender();
		await sender.onewireReadTemperature(4, "28FF641E8D3C4A41");
		expect(sent[0].command.payload).toEqual({
			pin: 4,
			rom: "28FF641E8D3C4A41",
		});
		await expect(sender.onewireReadTemperature(4, "xyz")).rejects.toThrow(
			/invalid rom/,
		);
	});

	test("dht read sends the model and validates it", async () => {
		const { sender, sent } = makeSender();
		await sender.dhtRead(15, "dht22");
		expect(sent[0].command.payload).toEqual({ pin: 15, model: "dht22" });
		await expect(
			sender.dhtRead(15, "dht12" as "dht11" | "dht22"),
		).rejects.toThrow(/invalid model/);
	});

	test("configureFailsafe sends each pin with its state", async () => {
		const { sender, sent } = makeSender();
		await sender.configureFailsafe(30_000, { 4: "low", 5: "high" });
		expect(sent[0].command).toMatchObject({
			type: "configure_failsafe",
			payload: {
				timeout_ms: 30_000,
				outputs: [
					{ pin: 4, state: "low" },
					{ pin: 5, state: "high" },
				],
			},
		});
		// The board can refuse a pin, so the call waits for its answer.
		expect(sent[0].expectsResponse).toBe(true);
	});

	test("configureButton sends its options and waits for the board", async () => {
		const { sender, sent } = makeSender();
		await sender.configureButton(9, { doubleClickMs: 0, longPressMs: 1000 });
		expect(sent[0]).toMatchObject({
			command: {
				type: "configure_button",
				payload: {
					pin: 9,
					pull: "up",
					double_click_ms: 0,
					long_press_ms: 1000,
				},
			},
			expectsResponse: true,
		});
		await expect(sender.configureButton(9, { longPressMs: 1 })).rejects.toThrow(
			/invalid long_press_ms/,
		);
	});

	test("setLocalRules sends the rules in the words of the wire", async () => {
		const { sender, sent } = makeSender();
		await sender.setLocalRules([
			{
				when: { pin: 4, event: "click" },
				set: { pin: 5, state: "high", forMs: 5000 },
				onlyOffline: true,
			},
		]);
		expect(sent[0].command).toMatchObject({
			type: "configure_local_rules",
			payload: {
				rules: [
					{
						when: { pin: 4, event: "click" },
						set: { pin: 5, state: "high", for_ms: 5000 },
						only_offline: true,
					},
				],
			},
		});
	});

	test("setOfflineReadings sends a list with the entity ids", async () => {
		const { sender, sent } = makeSender();
		await sender.setOfflineReadings(300, {
			room: { read: "dht_celsius", pin: 4, model: "dht22" },
			chip: { read: "chip_temperature", scale: 1.8, offset: 32 },
		});
		expect(sent[0]).toMatchObject({
			command: {
				type: "configure_offline_readings",
				payload: {
					every_s: 300,
					readings: [
						{ entity_id: "room", read: "dht_celsius", pin: 4, model: "dht22" },
						{
							entity_id: "chip",
							read: "chip_temperature",
							scale: 1.8,
							offset: 32,
						},
					],
				},
			},
			expectsResponse: true,
		});
		const bad: [number, Record<string, unknown>, RegExp][] = [
			[0, {}, /invalid everySeconds/],
			[60, { "Bad id": { read: "chip_temperature" } }, /invalid entity id/],
			[60, { a: { read: "i2c" } }, /invalid read of a/],
			[60, { a: { read: "analog" } }, /invalid pin/i],
			[60, { a: { read: "dht_celsius", pin: 4 } }, /invalid model of a/],
			[60, { a: { read: "ds18b20", pin: 4, rom: "28" } }, /invalid rom of a/],
			[
				60,
				Object.fromEntries(
					Array.from({ length: 9 }, (_, i) => [
						`r${i}`,
						{ read: "chip_temperature" },
					]),
				),
				/up to 8/,
			],
		];
		for (const [every, readings, error] of bad) {
			await expect(
				sender.setOfflineReadings(every, readings as never),
			).rejects.toThrow(error);
		}
	});

	test("uartListen cuts lines by default", async () => {
		const { sender, sent } = makeSender();
		await sender.uartListen(1);
		await sender.uartListen(1, { idleMs: 50 });
		await sender.uartListen(1, { end: ["0xFF", "0xFF"] });
		await sender.uartStopListening(1);
		expect(sent.map(({ command }) => command.payload)).toEqual([
			{ port: 1, enable: true, end: ["0x0A"] },
			{ port: 1, enable: true, idle_ms: 50 },
			{ port: 1, enable: true, end: ["0xFF", "0xFF"] },
			{ port: 1, enable: false },
		]);
		await expect(sender.uartListen(1, { end: "" })).rejects.toThrow(
			/invalid end/,
		);
		await expect(sender.uartListen(1, { end: "12345" })).rejects.toThrow(
			/invalid end/,
		);
		await expect(sender.uartListen(1, { idleMs: 1 })).rejects.toThrow(
			/invalid idle_ms/,
		);
	});

	test("counters have defaults for a contact to GND", async () => {
		const { sender, sent } = makeSender();
		await sender.configureCounter(4);
		await sender.configureCounter(4, { pinB: 5, pull: "none" });
		expect(sent.map(({ command }) => command.payload)).toEqual([
			{ pin: 4, edge: "falling", pull: "up", debounce_us: 0 },
			{ pin: 4, pin_b: 5, edge: "falling", pull: "none", debounce_us: 0 },
		]);
		await expect(sender.configureCounter(4, { pinB: 4 })).rejects.toThrow(
			/invalid pinB/,
		);
	});

	test("setServo turns an angle into a pulse at 50 Hz", async () => {
		const { sender, sent } = makeSender();
		await sender.setServo(5, 0);
		await sender.setServo(5, 90, { minUs: 1000, maxUs: 2000 });
		expect(sent.map(({ command }) => command.payload)).toEqual([
			{ pin: 5, frequency: 50, duty_cycle: 0.0272 },
			{ pin: 5, frequency: 50, duty_cycle: 0.075 },
		]);
		await expect(sender.setServo(5, 181)).rejects.toThrow(/invalid angle/);
		await expect(sender.setServo(5, 1, { minUs: 3000 })).rejects.toThrow(
			/invalid minUs/,
		);
	});

	test("capability gate rejects before touching the transport", async () => {
		const { sender, sent } = makeSender(["reboot"]);
		await expect(sender.dhtRead(4, "dht22")).rejects.toMatchObject({
			code: "command_not_supported",
		});
		expect(sent).toHaveLength(0);
	});
});
