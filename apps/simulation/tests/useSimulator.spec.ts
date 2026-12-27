import {
	DEFAULT_ANALOG_READ,
	DEFAULT_DHT_HUMIDITY_PCT,
	DEFAULT_ONEWIRE_ROM,
	DEFAULT_TEMPERATURE_CELSIUS,
	DEVICE_COMMAND_TYPES,
	type DeviceCommand,
	type DeviceCommandType,
	defaultCommandResponse,
} from "@devicesdk/core";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { useSimulator } from "../src/composables/useSimulator";
import { SIMULATOR_COMMAND_CAPABILITIES } from "../src/lib/capabilities";

function command(
	type: string,
	payload: Record<string, unknown>,
): DeviceCommand {
	return { id: "msg-1", type, payload } as DeviceCommand;
}

describe("useSimulator - onewire/dht commands", () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it("answers onewire_search with the canned ROM", () => {
		const { handleDeviceCommand } = useSimulator();
		const cmd = command("onewire_search", { pin: 4 });
		const reply = handleDeviceCommand(cmd);
		expect(reply).toEqual(defaultCommandResponse(cmd));
		expect(reply?.type).toBe("onewire_search_result");
		expect(reply?.payload).toEqual({
			pin: 4,
			roms: [DEFAULT_ONEWIRE_ROM],
		});
	});

	it("answers a Skip ROM read with an empty rom string", () => {
		const { handleDeviceCommand } = useSimulator();
		const cmd = command("onewire_read_temp", { pin: 4 });
		const reply = handleDeviceCommand(cmd);
		expect(reply).toEqual(defaultCommandResponse(cmd));
		expect(reply?.type).toBe("onewire_temp_result");
		expect(reply?.payload).toEqual({
			pin: 4,
			rom: "",
			celsius: DEFAULT_TEMPERATURE_CELSIUS,
		});
	});

	it("echoes the addressed rom on a multi-drop read", () => {
		const { handleDeviceCommand } = useSimulator();
		const reply = handleDeviceCommand(
			command("onewire_read_temp", {
				pin: 4,
				rom: "28FF641E8D3C4A41",
			}),
		);
		expect(reply?.type).toBe("onewire_temp_result");
		expect((reply?.payload as { rom: string }).rom).toBe("28FF641E8D3C4A41");
	});

	it("rejects a malformed rom with a command_error, like the firmwares", () => {
		const { handleDeviceCommand } = useSimulator();
		const reply = handleDeviceCommand(
			command("onewire_read_temp", { pin: 4, rom: "28FF" }),
		);
		expect(reply?.type).toBe("command_error");
		expect((reply?.payload as { error: string }).error).toMatch(/Invalid rom/);
	});

	it("rejects a lowercase rom, like the firmwares", () => {
		const { handleDeviceCommand } = useSimulator();
		const reply = handleDeviceCommand(
			command("onewire_read_temp", { pin: 4, rom: "28ff641e8d3c4a41" }),
		);
		expect(reply?.type).toBe("command_error");
	});

	it("answers dht_read with the shared deterministic defaults", () => {
		const { handleDeviceCommand } = useSimulator();
		const cmd = command("dht_read", { pin: 15, model: "dht22" });
		const first = handleDeviceCommand(cmd);
		const second = handleDeviceCommand(cmd);
		expect(first).toEqual(defaultCommandResponse(cmd));
		expect(first).toEqual(second);
		expect(first?.type).toBe("dht_read_result");
		expect(first?.payload).toEqual({
			pin: 15,
			celsius: DEFAULT_TEMPERATURE_CELSIUS,
			humidity_pct: DEFAULT_DHT_HUMIDITY_PCT,
		});
	});
});

describe("useSimulator - shared defaults and capabilities", () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it("matches the harness defaults for sensors, analog reads and set_pin_config", () => {
		const { handleDeviceCommand } = useSimulator();
		const cases: Array<[string, Record<string, unknown>]> = [
			["get_temperature", {}],
			["get_pin_state", { pin: 4, mode: "digital" }],
			["get_pin_state", { pin: 4, mode: "analog" }],
			[
				"set_pin_config",
				{ pin: 4, mode: "digital", report_policy: "on_change" },
			],
			["dht_read", { pin: 15, model: "dht22" }],
			["onewire_search", { pin: 4 }],
			["onewire_read_temp", { pin: 4 }],
			["i2c_scan", { bus: 0 }],
			["i2c_read", { bus: 0, address: "0x3c", bytes_to_read: 2 }],
			["spi_transfer", { bus: 0, data: ["0x00", "0x00"] }],
			["spi_read", { bus: 0, bytes_to_read: 2 }],
		];

		for (const [type, payload] of cases) {
			const cmd = command(type, payload);
			expect(handleDeviceCommand(cmd), type).toEqual(
				defaultCommandResponse(cmd),
			);
		}
		const analog = handleDeviceCommand(
			command("get_pin_state", { pin: 4, mode: "analog" }),
		);
		expect(analog?.payload).toEqual({
			pin: 4,
			mode: "analog",
			value: DEFAULT_ANALOG_READ,
		});
	});

	it("announces exactly the command types the platform defines", () => {
		expect(SIMULATOR_COMMAND_CAPABILITIES).toHaveLength(
			DEVICE_COMMAND_TYPES.length,
		);
		expect([...SIMULATOR_COMMAND_CAPABILITIES].sort()).toEqual(
			[...DEVICE_COMMAND_TYPES].sort(),
		);
		expect(new Set(SIMULATOR_COMMAND_CAPABILITIES).size).toBe(
			SIMULATOR_COMMAND_CAPABILITIES.length,
		);
	});

	it("handles every announced capability without a command_error", () => {
		const { handleDeviceCommand } = useSimulator();
		const payloads: Record<DeviceCommandType, Record<string, unknown>> = {
			set_gpio_state: { pin: 1, state: "high" },
			get_pin_state: { pin: 1, mode: "digital" },
			set_pwm_state: { pin: 2, frequency: 1000, duty_cycle: 0.5 },
			set_pin_config: { pin: 3, mode: "digital", report_policy: "on_change" },
			i2c_scan: { bus: 0 },
			i2c_read: { bus: 0, address: "0x3c", bytes_to_read: 2 },
			i2c_write: { bus: 0, address: "0x3c", data: ["0x00"] },
			i2c_configure: { bus: 0, sda_pin: 1, scl_pin: 2 },
			i2c_batch_write: { bus: 0, address: "0x3c", writes: [["0x00"]] },
			display_update: {
				bus: 0,
				address: "0x3c",
				controller: "ssd1306",
				width: 128,
				height: 64,
				segments: [],
			},
			configure_button: { pin: 4 },
			configure_offline_readings: { every_s: 60, readings: [] },
			uart_listen: { port: 1, enable: true, end: ["0x0A"] },
			configure_local_rules: { rules: [] },
			configure_gpio_input_monitoring: { pin: 4, enable: true, pull: "up" },
			reboot: {},
			get_temperature: {},
			watchdog_configure: { timeout_ms: 1000, enable: true },
			watchdog_feed: {},
			configure_failsafe: {
				timeout_ms: 1000,
				outputs: [{ pin: 4, state: "low" }],
			},
			spi_configure: {
				bus: 0,
				clk_pin: 1,
				mosi_pin: 2,
				miso_pin: 3,
				cs_pin: 4,
				frequency: 1_000_000,
				mode: 0,
			},
			spi_transfer: { bus: 0, data: ["0x00", "0x00"] },
			spi_write: { bus: 0, data: ["0x00"] },
			spi_read: { bus: 0, bytes_to_read: 2 },
			uart_configure: {
				port: 1,
				tx_pin: 17,
				rx_pin: 16,
				baud_rate: 115200,
			},
			uart_write: { port: 1, data: ["0x41"] },
			uart_read: { port: 1, bytes_to_read: 4 },
			pio_ws2812_configure: { pin: 5, num_leds: 2 },
			pio_ws2812_update: { pixels: [[0, 0, 0]] },
			onewire_search: { pin: 4 },
			onewire_read_temp: { pin: 4 },
			dht_read: { pin: 15, model: "dht22" },
			counter_configure: {
				pin: 4,
				edge: "falling",
				pull: "up",
				debounce_us: 0,
			},
			counter_read: { pin: 4, reset: false },
			deep_sleep: { seconds: 600 },
		};

		for (const capability of SIMULATOR_COMMAND_CAPABILITIES) {
			const reply = handleDeviceCommand(
				command(capability, payloads[capability]),
			);
			expect(reply, capability).not.toBeNull();
			expect(reply?.type, capability).not.toBe("command_error");
		}
	});
});
