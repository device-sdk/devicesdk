import { describe, expect, test } from "vitest";
import {
	DEFAULT_ANALOG_READ,
	DEFAULT_DHT_HUMIDITY_PCT,
	DEFAULT_ONEWIRE_ROM,
	DEFAULT_TEMPERATURE_CELSIUS,
	defaultCommandResponse,
} from "../src/commandDefaults.js";
import type { DeviceCommandType } from "../src/commands.js";
import { defaultResponse } from "../src/harness/fakeDevice.js";

function cmd(type: DeviceCommandType, payload: Record<string, unknown> = {}) {
	return { id: "msg-1", type, payload, at: 0 };
}

describe("shared default command responses", () => {
	test("exposes one value set for sensors and analog reads", () => {
		expect(DEFAULT_TEMPERATURE_CELSIUS).toBe(21.5);
		expect(DEFAULT_DHT_HUMIDITY_PCT).toBe(45);
		expect(DEFAULT_ONEWIRE_ROM).toBe("28FF641E8D3C4A41");
		expect(DEFAULT_ANALOG_READ).toBe(2048);
	});

	test("answers sensor and pin commands with deterministic defaults", () => {
		expect(defaultCommandResponse(cmd("get_temperature"))).toEqual({
			id: "msg-1",
			type: "temperature_result",
			payload: { celsius: 21.5 },
		});
		expect(
			defaultCommandResponse(cmd("get_pin_state", { pin: 3, mode: "analog" })),
		).toEqual({
			id: "msg-1",
			type: "pin_state_update",
			payload: { pin: 3, mode: "analog", value: 2048 },
		});
		expect(
			defaultCommandResponse(cmd("get_pin_state", { pin: 3, mode: "digital" })),
		).toEqual({
			id: "msg-1",
			type: "pin_state_update",
			payload: { pin: 3, mode: "digital", value: "low" },
		});
		expect(defaultCommandResponse(cmd("onewire_search", { pin: 4 }))).toEqual({
			id: "msg-1",
			type: "onewire_search_result",
			payload: { pin: 4, roms: ["28FF641E8D3C4A41"] },
		});
		expect(
			defaultCommandResponse(cmd("onewire_read_temp", { pin: 4 })),
		).toEqual({
			id: "msg-1",
			type: "onewire_temp_result",
			payload: { pin: 4, rom: "", celsius: 21.5 },
		});
		expect(
			defaultCommandResponse(cmd("dht_read", { pin: 15, model: "dht22" })),
		).toEqual({
			id: "msg-1",
			type: "dht_read_result",
			payload: { pin: 15, celsius: 21.5, humidity_pct: 45 },
		});
	});

	test("returns ack defaults for reboot and set_pin_config", () => {
		for (const type of [
			"reboot",
			"set_pin_config",
			"set_gpio_state",
		] as const) {
			expect(defaultCommandResponse(cmd(type))).toEqual({
				id: "msg-1",
				type: "command_ack",
				payload: { command_type: type },
			});
		}
		expect(defaultResponse(cmd("get_temperature"))).toEqual(
			defaultCommandResponse(cmd("get_temperature")),
		);
	});
});
