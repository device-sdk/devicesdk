import { describe, expect, test } from "bun:test";
import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import {
	COMMAND_CLASSES,
	commandClass,
	commandEffects,
	requiresConfirmation,
} from "../../src/foundation/commandSafety";

/**
 * The confirm gate is only as good as the classification: a command that
 * slips through as `actuate` executes without confirmation. This suite pins
 * every command type to a class and the disruptive set to exactly the two
 * commands that restart or re-arm the device.
 */
describe("device command classification", () => {
	test("every command type is classified", () => {
		for (const type of DEVICE_COMMAND_TYPES) {
			expect({ type, classified: type in COMMAND_CLASSES }).toEqual({
				type,
				classified: true,
			});
		}
		expect(Object.keys(COMMAND_CLASSES).sort()).toEqual(
			[...DEVICE_COMMAND_TYPES].sort(),
		);
	});

	test("only reboot and watchdog_configure are disruptive", () => {
		const disruptive = DEVICE_COMMAND_TYPES.filter((type) =>
			requiresConfirmation(type),
		);
		expect(disruptive).toEqual(["reboot", "watchdog_configure"]);
	});

	test("observation commands are read-only, the rest actuate", () => {
		const readOnly = DEVICE_COMMAND_TYPES.filter(
			(type) => commandClass(type) === "read",
		);
		expect(readOnly).toEqual([
			"get_pin_state",
			"i2c_scan",
			"i2c_read",
			"get_temperature",
			"spi_read",
			"uart_read",
			"onewire_search",
			"onewire_read_temp",
			"dht_read",
			"counter_read",
		]);
		for (const type of ["set_gpio_state", "watchdog_feed", "display_update"]) {
			expect(commandClass(type as (typeof DEVICE_COMMAND_TYPES)[number])).toBe(
				"actuate",
			);
		}
	});

	test("every command has an effect sentence for the plan", () => {
		for (const type of DEVICE_COMMAND_TYPES) {
			const effects = commandEffects(type);
			expect(effects.length).toBeGreaterThan(0);
			expect(effects.join(" ").length).toBeGreaterThan(20);
		}
		expect(commandEffects("reboot").join(" ")).toContain("Restarts the device");
		expect(commandEffects("watchdog_configure").join(" ")).toContain(
			"watchdog",
		);
	});

	test("bus-facing reads describe their bus traffic", () => {
		// A read is not free on a shared bus; the plan must not claim otherwise.
		expect(commandEffects("i2c_scan").join(" ")).toContain("bus");
		expect(commandEffects("onewire_search").join(" ")).toContain("OneWire");
		expect(commandEffects("onewire_read_temp").join(" ")).toContain(
			"conversion",
		);
		expect(commandEffects("dht_read").join(" ")).toContain("timing");
		expect(commandEffects("i2c_read").join(" ")).toContain("bus");
	});
});
