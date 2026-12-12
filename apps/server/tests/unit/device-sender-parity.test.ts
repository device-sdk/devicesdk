import { describe, expect, test } from "bun:test";
import {
	DEVICE_COMMAND_TYPES,
	validateDeviceCommandPayload,
} from "@devicesdk/core";
import {
	LocalDeviceSender,
	type SenderTransport,
} from "../../src/runtime/deviceSender";

/** The production sender wired to an in-memory transport (no device). */
function makeSender(): { sender: LocalDeviceSender; sent: unknown[] } {
	const sent: unknown[] = [];
	const transport: SenderTransport = {
		sendCommandWithoutAck: (command) => sent.push(command),
		sendCommandAndWaitForResponse: async (command) => {
			sent.push(command);
			return {
				id: command.id,
				type: "command_ack",
				payload: { command_type: command.type },
			};
		},
		kvGet: async () => undefined,
		kvPut: async () => {},
		kvDelete: async () => false,
		persistLog: () => {},
		emitState: () => {},
		getFirmwareInfo: () => ({ firmwareVersion: null, deviceType: null }),
		getFirmwareCapabilities: () => ({
			protocol: 1,
			firmwareVersion: "test",
			deviceType: "pico-w",
			capabilities: [...DEVICE_COMMAND_TYPES],
			limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
		}),
	};
	return { sender: new LocalDeviceSender(transport), sent };
}

describe("server sender and shared validator agree", () => {
	const invalid: Array<
		[(s: LocalDeviceSender) => Promise<unknown>, Record<string, unknown>]
	> = [
		[
			(s) => s.setGpioState(100, "high"),
			{ type: "set_gpio_state", payload: { pin: 100, state: "high" } },
		],
		[
			(s) => s.setPwmState(1, 1000, 50),
			{
				type: "set_pwm_state",
				payload: { pin: 1, frequency: 1000, duty_cycle: 50 },
			},
		],
		[
			(s) => s.i2cWrite(0, "60", ["0x00"]),
			{ type: "i2c_write", payload: { bus: 0, address: "60", data: ["0x00"] } },
		],
		[
			(s) => s.i2cRead(0, "0x76", 0),
			{
				type: "i2c_read",
				payload: { bus: 0, address: "0x76", bytes_to_read: 0 },
			},
		],
		[
			(s) => s.pioWs2812Update([[256, 0, 0]]),
			{ type: "pio_ws2812_update", payload: { pixels: [[256, 0, 0]] } },
		],
		[
			(s) => s.onewireReadTemperature(4, "lowercase"),
			{ type: "onewire_read_temp", payload: { pin: 4, rom: "lowercase" } },
		],
		[
			(s) => s.dhtRead(29, "dht22"),
			{ type: "dht_read", payload: { pin: 29, model: "dht22" } },
		],
	];

	test("every invalid call is rejected by both, before touching the transport", async () => {
		for (const [call, command] of invalid) {
			const { sender, sent } = makeSender();
			await expect(call(sender)).rejects.toMatchObject({
				code: "invalid_argument",
			});
			expect(sent).toHaveLength(0);
			expect(() => validateDeviceCommandPayload(command as never)).toThrow(
				/invalid/,
			);
		}
	});

	test("valid calls pass both paths and reach the transport", async () => {
		const { sender, sent } = makeSender();
		await sender.setGpioState(99, "high");
		await sender.i2cRead(0, "0x76", 1, "0xD0");
		await sender.dhtRead(15, "dht22");
		expect(sent.map((c) => (c as { type: string }).type)).toEqual([
			"set_gpio_state",
			"i2c_read",
			"dht_read",
		]);
		for (const command of [
			{ type: "set_gpio_state", payload: { pin: 99, state: "high" } },
			{
				type: "i2c_read",
				payload: {
					bus: 0,
					address: "0x76",
					bytes_to_read: 1,
					register_to_read: "0xD0",
				},
			},
			{ type: "dht_read", payload: { pin: 15, model: "dht22" } },
		]) {
			expect(() =>
				validateDeviceCommandPayload(command as never),
			).not.toThrow();
		}
	});
});
