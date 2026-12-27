import { describe, expect, test } from "vitest";
import { validateDeviceCommandPayload } from "../src/validation";

describe("validateDeviceCommandPayload", () => {
	test("accepts valid payloads for every command family", () => {
		const valid = [
			{ type: "set_gpio_state", payload: { pin: 99, state: "high" } },
			{
				type: "set_pwm_state",
				payload: { pin: 16, frequency: 1000, duty_cycle: 0.5 },
			},
			{ type: "get_pin_state", payload: { pin: 26, mode: "analog" } },
			{ type: "i2c_scan", payload: { bus: 0 } },
			{
				type: "i2c_write",
				payload: { bus: 0, address: "0x3C", data: ["0xAE", "0xD5"] },
			},
			{
				type: "i2c_read",
				payload: {
					bus: 1,
					address: "0x76",
					bytes_to_read: 2,
					register_to_read: "0xD0",
				},
			},
			{
				type: "spi_configure",
				payload: {
					bus: 0,
					clk_pin: 2,
					mosi_pin: 3,
					miso_pin: 4,
					cs_pin: 5,
					frequency: 1_000_000,
					mode: 0,
				},
			},
			{
				type: "uart_configure",
				payload: {
					port: 0,
					tx_pin: 0,
					rx_pin: 1,
					baud_rate: 115200,
					data_bits: 8,
					stop_bits: 1,
					parity: "none",
				},
			},
			{
				type: "uart_read",
				payload: { port: 1, bytes_to_read: 8, timeout_ms: 10_000 },
			},
			{
				type: "pio_ws2812_update",
				payload: {
					pixels: [
						[255, 0, 0],
						[0, 255, 0],
					],
				},
			},
			{
				type: "onewire_read_temp",
				payload: { pin: 4, rom: "28FF641E8D3C4A41" },
			},
			{ type: "dht_read", payload: { pin: 15, model: "dht22" } },
			{ type: "counter_read", payload: { pin: 39, reset: false } },
			{ type: "deep_sleep", payload: { seconds: 600 } },
		] as const;
		for (const command of valid) {
			expect(() =>
				validateDeviceCommandPayload(command as never),
			).not.toThrow();
		}
	});

	test("rejects the same bad arguments the server rejects", () => {
		const invalid = [
			[{ type: "set_gpio_state", payload: { pin: 100, state: "high" } }, "pin"],
			[{ type: "set_gpio_state", payload: { pin: 1, state: "on" } }, "state"],
			[
				{
					type: "set_pwm_state",
					payload: { pin: 1, frequency: 1000, duty_cycle: 50 },
				},
				"dutyCycle",
			],
			[
				{
					type: "set_pwm_state",
					payload: { pin: 1, frequency: 0, duty_cycle: 0.5 },
				},
				"frequency",
			],
			[
				{ type: "i2c_write", payload: { bus: 8, address: "0x3C", data: [] } },
				"bus",
			],
			[
				{ type: "i2c_write", payload: { bus: 0, address: "60", data: [] } },
				"I2C address",
			],
			[
				{
					type: "i2c_write",
					payload: { bus: 0, address: "0x3C", data: ["AE"] },
				},
				"data byte",
			],
			[
				{
					type: "i2c_read",
					payload: { bus: 0, address: "0x3C", bytes_to_read: 0 },
				},
				"bytesToRead",
			],
			[
				{
					type: "i2c_read",
					payload: {
						bus: 0,
						address: "0x3C",
						bytes_to_read: 1,
						register_to_read: "D0",
					},
				},
				"registerToRead",
			],
			[
				{
					type: "spi_configure",
					payload: {
						bus: 0,
						clk_pin: 2,
						mosi_pin: 3,
						miso_pin: 4,
						cs_pin: 5,
						frequency: 1_000_000,
						mode: 4,
					},
				},
				"mode",
			],
			[
				{
					type: "uart_configure",
					payload: { port: 0, tx_pin: 0, rx_pin: 1, baud_rate: 10 },
				},
				"baudRate",
			],
			[
				// One millisecond above the firmware ceiling (10 s).
				{
					type: "uart_read",
					payload: { port: 1, bytes_to_read: 8, timeout_ms: 10_001 },
				},
				"timeoutMs",
			],
			[
				{ type: "pio_ws2812_update", payload: { pixels: [[256, 0, 0]] } },
				"pixels[0]",
			],
			[
				{
					type: "onewire_read_temp",
					payload: { pin: 4, rom: "28ff641e8d3c4a41" },
				},
				"rom",
			],
			[{ type: "dht_read", payload: { pin: 29, model: "dht22" } }, "pin"],
			[{ type: "dht_read", payload: { pin: 4, model: "dht20" } }, "model"],
			[{ type: "counter_read", payload: { pin: 99 } }, "pin"],
			[{ type: "deep_sleep", payload: { seconds: 0 } }, "seconds"],
			[{ type: "counter_configure", payload: { pin: 4, edge: "low" } }, "edge"],
			[
				{
					type: "counter_configure",
					payload: {
						pin: 4,
						edge: "both",
						pull: "up",
						debounce_us: 100_001,
					},
				},
				"debounceUs",
			],
		] as const;
		for (const [command, field] of invalid) {
			expect(() => validateDeviceCommandPayload(command as never)).toThrow(
				new RegExp(`invalid ${field.replace(/[[\]]/g, "\\$&")}`),
			);
		}
	});

	test("configure_local_rules checks every rule", () => {
		const check =
			(...rules: unknown[]) =>
			() =>
				validateDeviceCommandPayload({
					type: "configure_local_rules",
					payload: { rules },
				} as never);
		const set = { pin: 5, state: "high" };
		const click = { when: { pin: 4, event: "click" }, set };
		expect(check()).not.toThrow();
		expect(check(click, { when: { pin: 3, below: 900 }, set })).not.toThrow();
		expect(check(null)).toThrow(/invalid when of rule 0/);
		expect(check(click, { when: { pin: 4 }, set })).toThrow(
			/invalid when of rule 1/,
		);
		expect(check({ when: { pin: 4, event: "tap" }, set })).toThrow(
			/invalid event of rule 0/,
		);
		expect(check({ when: { pin: 4, above: 5000 }, set })).toThrow(
			/invalid level/,
		);
		expect(check({ ...click, set: { pin: 5, state: "on" } })).toThrow(
			/invalid set/,
		);
		expect(check(...Array(17).fill(click))).toThrow(/up to 16/);
	});

	test("configure_failsafe checks the time and every output", () => {
		const check = (timeout_ms: unknown, outputs: unknown) => () =>
			validateDeviceCommandPayload({
				type: "configure_failsafe",
				payload: { timeout_ms, outputs },
			} as never);
		expect(check(30_000, [{ pin: 4, state: "low" }])).not.toThrow();
		expect(check(1_000, [])).not.toThrow();
		expect(check(999, [])).toThrow(/invalid timeoutMs/);
		expect(check(30_000, undefined)).toThrow(/invalid outputs/);
		expect(check(30_000, [{ pin: 4, state: "on" }])).toThrow(
			/invalid state of pin 4/,
		);
		expect(check(30_000, [{ pin: 400, state: "low" }])).toThrow(/invalid pin/);
		expect(
			check(
				30_000,
				Array.from({ length: 17 }, (_, pin) => ({ pin, state: "low" })),
			),
		).toThrow(/invalid outputs/);
	});

	test("rejects more than 1024 hex bytes before the wire", () => {
		const tooMany = Array.from({ length: 1025 }, () => "0x00");
		expect(() =>
			validateDeviceCommandPayload({
				type: "uart_write",
				payload: { port: 1, data: tooMany },
			} as never),
		).toThrow(/invalid data/);
	});

	test("throws invalid_argument with a docs link", () => {
		try {
			validateDeviceCommandPayload({
				type: "set_gpio_state",
				payload: { pin: 100, state: "high" },
			} as never);
			expect.unreachable();
		} catch (error) {
			expect(error).toMatchObject({ code: "invalid_argument" });
			expect((error as { docs: string }).docs).toContain("docs.devicesdk.com");
		}
	});
});
