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

	test("capability gate rejects before touching the transport", async () => {
		const { sender, sent } = makeSender(["reboot"]);
		await expect(sender.dhtRead(4, "dht22")).rejects.toMatchObject({
			code: "command_not_supported",
		});
		expect(sent).toHaveLength(0);
	});
});
