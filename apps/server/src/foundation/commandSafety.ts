import type { DEVICE_COMMAND_TYPES, DeviceCommandType } from "@devicesdk/core";

/**
 * Command classification for action control (plans/016 F2.3).
 *
 * The MCP surface requires `confirm: true` for a command that restarts or
 * blocks the device, and offers `dry_run: true` for every hardware command.
 * The classification is data, not a heuristic: every command type in
 * `DEVICE_COMMAND_TYPES` must appear here, enforced at compile time below and
 * by `tests/unit/command-safety.test.ts`.
 *
 * Classes:
 * - `read`: observes state only (no output pin, no bus write, no reset).
 * - `actuate`: changes outputs/buses/displays. Physical, but reversible and
 *   part of normal agent work (blink an LED, write an I2C register).
 * - `disrupt`: restarts the device or changes its reset/blocking behaviour.
 *   These need confirmation because the device drops its WebSocket, the
 *   current script stops, and a mistake can leave the device unresponsive.
 *
 * `confirm` is a UX guard, not a security control: the real control is the
 * `hardware` token scope (enforced per route) plus the MCP annotations. A
 * human driving the REST API or the CLI already expressed intent explicitly,
 * which is why the REST `/command` route has no confirm gate (decision in
 * plans/016 F2.3; see the comment in endpoints/devices/sendCommand.ts).
 */
export type CommandClass = "read" | "actuate" | "disrupt";

export const COMMAND_CLASSES = {
	set_gpio_state: "actuate",
	get_pin_state: "read",
	set_pwm_state: "actuate",
	set_pin_config: "actuate",
	i2c_scan: "read",
	i2c_read: "read",
	i2c_write: "actuate",
	i2c_configure: "actuate",
	i2c_batch_write: "actuate",
	display_update: "actuate",
	configure_gpio_input_monitoring: "actuate",
	configure_button: "actuate",
	uart_listen: "actuate",
	// Restarts the device: the WebSocket drops, the script stops and the
	// device reboots into the deployed version.
	reboot: "disrupt",
	get_temperature: "read",
	// Changes the hardware watchdog: a too-short timeout or a disabled guard
	// changes whether a hung script resets the device, and reconfiguring it
	// can trip an immediate reset. Treated as disruptive on purpose.
	watchdog_configure: "disrupt",
	watchdog_feed: "actuate",
	configure_failsafe: "actuate",
	configure_local_rules: "actuate",
	configure_offline_readings: "actuate",
	spi_configure: "actuate",
	spi_transfer: "actuate",
	spi_write: "actuate",
	spi_read: "read",
	uart_configure: "actuate",
	uart_write: "actuate",
	uart_read: "read",
	pio_ws2812_configure: "actuate",
	pio_ws2812_update: "actuate",
	onewire_search: "read",
	onewire_read_temp: "read",
	dht_read: "read",
	counter_configure: "actuate",
	deep_sleep: "actuate",
	counter_read: "read",
} as const satisfies Record<DeviceCommandType, CommandClass>;

// Compile-time guard: adding a command to DEVICE_COMMAND_TYPES without
// classifying it here is a type error, so it cannot default to "safe".
type UnclassifiedCommand = Exclude<
	(typeof DEVICE_COMMAND_TYPES)[number],
	keyof typeof COMMAND_CLASSES
>;
const _allCommandsClassified: UnclassifiedCommand extends never ? true : never =
	true;
void _allCommandsClassified;

export function commandClass(type: DeviceCommandType): CommandClass {
	return COMMAND_CLASSES[type];
}

/** True when the command needs `confirm: true` on the MCP surface. */
export function requiresConfirmation(type: DeviceCommandType): boolean {
	return commandClass(type) === "disrupt";
}

/**
 * Human-readable effects for a plan, so the agent can tell the user what a
 * `confirm` would do before doing it.
 */
export function commandEffects(type: DeviceCommandType): string[] {
	// Bus-facing reads are still bus traffic: a scan or a OneWire conversion can
	// disturb or slow another device sharing the pins, so the plan says so
	// instead of claiming "read-only, nothing changes".
	switch (type) {
		case "i2c_scan":
			return [
				"Scans every address on the I2C bus: generates bus traffic and can disturb a device mid-transfer on a shared bus.",
			];
		case "i2c_read":
			return [
				"Reads registers over the I2C bus (traffic on a bus shared with every device on it).",
			];
		case "spi_read":
			return [
				"Reads over SPI; the bus is shared, so the transfer clocks every device wired to it.",
			];
		case "uart_read":
			return ["Reads from the UART, consuming whatever the peer had buffered."];
		case "onewire_search":
			return [
				"Drives the OneWire bus to enumerate ROM codes: every sensor on that pin responds to the search.",
			];
		case "onewire_read_temp":
			return [
				"Reads a DS18B20 over OneWire; a temperature conversion holds the bus for up to ~750 ms.",
			];
		case "dht_read":
			return [
				"Reads a DHT11/DHT22 on the given pin (tight line timing: other traffic on that pin can corrupt the reading).",
			];
		case "deep_sleep":
			return [
				"Turns the board off for the given seconds (ESP32). It cannot be reached until it wakes up, and its pins lose their state.",
			];
		case "counter_read":
			return [
				"Reads a pulse counter; with `reset: true` the count starts again from zero, and the script loses those pulses.",
			];
		case "get_temperature":
			return ["Reads the onboard temperature sensor."];
		default:
			break;
	}

	if (type === "configure_failsafe") {
		return [
			"Changes what the outputs do when the device loses the server: this replaces the fail-safe that the script configured, until the device restarts or the script sets it again.",
		];
	}
	if (type === "configure_local_rules") {
		return [
			"Replaces the rules that the board follows by itself, also in its flash memory. The script sets its own again when the device connects.",
		];
	}
	if (type === "configure_offline_readings") {
		return [
			"Replaces what the board reads by itself while it has no server, also in its flash memory. The script sets its own again when the device connects.",
		];
	}
	switch (commandClass(type)) {
		case "read":
			return ["Reads state from the device; no outputs or buses are changed."];
		case "actuate":
			return [
				"Changes an output, bus, display or watchdog feed on the connected device.",
			];
		default:
			break;
	}
	if (type === "reboot") {
		return [
			"Restarts the device: the WebSocket drops, the running script stops and the device reconnects and runs the deployed version.",
		];
	}
	return [
		"Reconfigures the hardware watchdog: changes whether and how fast a hung script resets the device, and can trip an immediate reset.",
	];
}

/** Effects shared by upload_script and deploy_version when the device is up. */
export const SCRIPT_DEPLOY_EFFECTS = [
	"Restarts the connected device to load the new script version: the WebSocket drops, the running script stops and the device reconnects.",
];
