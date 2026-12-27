import type { DeviceCommand } from "./commands.js";

/**
 * Argument validation shared by the production sender and the headless
 * harness. Extracted from `apps/server/src/runtime/deviceSender.ts` so a
 * script that passes `devicesdk test` cannot fail only when it reaches a real
 * device.
 *
 * Every error has the same shape the server has always thrown:
 * `DeviceSDK: invalid <field> (<value>). Expected <shape>. See <docs>` with
 * `code: "invalid_argument"` and `docs`.
 */

const DEVICE_DOCS = "https://docs.devicesdk.com/concepts/device-api/";
const I2C_DOCS = "https://docs.devicesdk.com/guides/using-i2c/";
const SPI_DOCS = "https://docs.devicesdk.com/guides/using-spi/";
const UART_DOCS = "https://docs.devicesdk.com/guides/using-uart/";
const WS2812_DOCS = "https://docs.devicesdk.com/guides/addressable-leds/";
const OFFLINE_DOCS = "https://docs.devicesdk.com/guides/offline-readings/";
const SENSOR_DOCS = "https://docs.devicesdk.com/concepts/device-api/";

export const PIN_MIN = 0;
export const PIN_MAX = 99;
export const SENSOR_PIN_MAX = 28;
export const I2C_ADDRESS_RE = /^0x[0-9A-Fa-f]{1,2}$/;
const LOCAL_RULE_EVENTS = new Set<unknown>([
	"high",
	"low",
	"click",
	"double_click",
	"long_press",
]);
export const I2C_BYTE_RE = /^0x[0-9A-Fa-f]{1,2}$/;
export const FAILSAFE_MIN_MS = 1_000;
export const FAILSAFE_MAX_MS = 86_400_000;
export const FAILSAFE_MAX_OUTPUTS = 16;
export const LOCAL_RULES_MAX = 16;
export const LOCAL_RULE_MAX_FOR_MS = 86_400_000;
export const OFFLINE_READINGS_MAX = 8;
export const OFFLINE_MAX_EVERY_S = 86_400;
const OFFLINE_ENTITY_ID_RE = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const OFFLINE_SOURCES = new Set<unknown>([
	"analog",
	"digital",
	"chip_temperature",
	"ds18b20",
	"dht_celsius",
	"dht_humidity",
	"counter",
]);
export const DEBOUNCE_MAX_MS = 1_000;
export const DOUBLE_CLICK_MAX_MS = 2_000;
export const LONG_PRESS_MIN_MS = 100;
export const LONG_PRESS_MAX_MS = 30_000;
export const UART_END_MAX = 4;
export const UART_IDLE_MIN_MS = 5;
export const UART_IDLE_MAX_MS = 10_000;
export const DEEP_SLEEP_MAX_SECONDS = 604_800;
export const COUNTER_MAX_DEBOUNCE_US = 100_000;
export const ONEWIRE_ROM_RE = /^[0-9A-F]{16}$/;

function fail(
	field: string,
	got: unknown,
	expected: string,
	docs: string,
): never {
	const error = new Error(
		`DeviceSDK: invalid ${field} (${JSON.stringify(got)}). Expected ${expected}. See ${docs}`,
	);
	(error as Error & { code?: string; docs?: string }).code = "invalid_argument";
	(error as Error & { code?: string; docs?: string }).docs = docs;
	throw error;
}

function isIntegerIn(value: unknown, min: number, max: number): boolean {
	return (
		Number.isInteger(value) &&
		(value as number) >= min &&
		(value as number) <= max
	);
}

function validateOptionalMs(
	payload: Record<string, unknown>,
	field: string,
	min: number,
	max: number,
): void {
	const value = payload[field];
	if (value !== undefined && !isIntegerIn(value, min, max)) {
		fail(field, value, `an integer in ${min}..${max}`, DEVICE_DOCS);
	}
}

function validateOfflineReading(reading: unknown): void {
	const { entity_id, read, pin, model, rom, scale, offset } = (reading ??
		{}) as Record<string, unknown>;
	if (typeof entity_id !== "string" || !OFFLINE_ENTITY_ID_RE.test(entity_id)) {
		fail(
			"entity id of an offline reading",
			entity_id,
			"up to 32 lowercase letters, digits, _, . or -",
			OFFLINE_DOCS,
		);
	}
	if (!OFFLINE_SOURCES.has(read)) {
		fail(
			`read of ${entity_id}`,
			read,
			[...OFFLINE_SOURCES].join(", "),
			OFFLINE_DOCS,
		);
	}
	if (read !== "chip_temperature") validatePin(pin, OFFLINE_DOCS);
	if (
		String(read).startsWith("dht_") &&
		model !== "dht11" &&
		model !== "dht22"
	) {
		fail(`model of ${entity_id}`, model, '"dht11" or "dht22"', OFFLINE_DOCS);
	}
	if (
		rom !== undefined &&
		(typeof rom !== "string" || !ONEWIRE_ROM_RE.test(rom))
	) {
		fail(`rom of ${entity_id}`, rom, "16 hex characters", OFFLINE_DOCS);
	}
	for (const value of [scale, offset]) {
		if (value !== undefined && !Number.isFinite(value)) {
			fail(`scale or offset of ${entity_id}`, value, "a number", OFFLINE_DOCS);
		}
	}
}

function validateLocalRule(rule: unknown, index: number): void {
	const { when, set } = (rule ?? {}) as Record<
		string,
		Record<string, unknown> | undefined
	>;
	const name = `rule ${index}`;
	const starts = ["event", "above", "below"].filter(
		(key) => when?.[key] !== undefined,
	);
	if (!when || starts.length !== 1) {
		fail(
			`when of ${name}`,
			when,
			"a pin with one of event, above or below",
			DEVICE_DOCS,
		);
	}
	validatePin(when.pin);
	if (when.event !== undefined) {
		if (!LOCAL_RULE_EVENTS.has(when.event)) {
			fail(
				`event of ${name}`,
				when.event,
				[...LOCAL_RULE_EVENTS].join(", "),
				DEVICE_DOCS,
			);
		}
	} else if (!isIntegerIn(when.above ?? when.below, 0, 4095)) {
		fail(
			`level of ${name}`,
			when.above ?? when.below,
			"an integer in 0..4095",
			DEVICE_DOCS,
		);
	}
	if (!set || !["high", "low", "toggle"].includes(set.state as string)) {
		fail(
			`set of ${name}`,
			set,
			'a pin with the state "high", "low" or "toggle"',
			DEVICE_DOCS,
		);
	}
	validatePin(set.pin);
	validateOptionalMs(set, "for_ms", 0, LOCAL_RULE_MAX_FOR_MS);
}

export function validatePin(pin: unknown, docs = DEVICE_DOCS): void {
	if (!isIntegerIn(pin, PIN_MIN, PIN_MAX)) {
		fail(
			"pin",
			pin,
			`an integer in ${PIN_MIN}..${PIN_MAX} (use 99 for the onboard LED)`,
			docs,
		);
	}
}

export function validateSensorPin(pin: unknown, docs = SENSOR_DOCS): void {
	if (!isIntegerIn(pin, 0, SENSOR_PIN_MAX)) {
		fail("pin", pin, `an integer in 0..${SENSOR_PIN_MAX}`, docs);
	}
}

export function validateBus(bus: unknown, docs = DEVICE_DOCS): void {
	if (!isIntegerIn(bus, 0, 7)) {
		fail("bus", bus, "a non-negative integer (typically 0 or 1)", docs);
	}
}

export function validateI2cAddress(address: unknown, docs = I2C_DOCS): void {
	if (typeof address !== "string" || !I2C_ADDRESS_RE.test(address)) {
		fail("I2C address", address, 'a 7-bit hex string like "0x3C"', docs);
	}
}

export function validateHexBytes(data: unknown, docs = I2C_DOCS): void {
	if (!Array.isArray(data)) {
		fail(
			"data",
			data,
			'an array of single-byte hex strings like ["0xAE", "0xD5"]',
			docs,
		);
	}
	if (data.length > 1024) {
		// The ESP32 firmware caps inline byte arrays at 1024 entries (and the
		// 4608-byte frame limit makes even that unreachable); fail here instead
		// of sending a command the device will reject.
		fail(
			"data",
			`an array with ${data.length} entries`,
			"at most 1024 single-byte entries",
			docs,
		);
	}
	for (const byte of data) {
		if (typeof byte !== "string" || !I2C_BYTE_RE.test(byte)) {
			fail(
				"data byte",
				byte,
				'a single-byte hex string like "0xAE" - one byte per array element, do not pack',
				docs,
			);
		}
	}
}

export function validatePixel(
	pixel: unknown,
	index: number,
	docs = WS2812_DOCS,
): asserts pixel is [number, number, number] {
	if (!Array.isArray(pixel) || pixel.length !== 3) {
		fail(`pixels[${index}]`, pixel, "an [r, g, b] triplet (each 0..255)", docs);
	}
	for (const channel of pixel as unknown[]) {
		if (!isIntegerIn(channel, 0, 255)) {
			fail(`pixels[${index}] channel`, channel, "an integer in 0..255", docs);
		}
	}
}

export function validateServo(
	angle: number,
	minUs: number,
	maxUs: number,
): void {
	if (!Number.isFinite(angle) || angle < 0 || angle > 180) {
		fail("angle", angle, "a number in 0..180", DEVICE_DOCS);
	}
	if (!(minUs >= 100 && maxUs <= 5000 && minUs < maxUs)) {
		fail(
			"minUs and maxUs",
			[minUs, maxUs],
			"pulses in 100..5000 microseconds, minUs below maxUs",
			DEVICE_DOCS,
		);
	}
}

/** Any input of the chip; the board refuses those that it does not have. */
function validateCounterPin(field: string, pin: unknown): void {
	if (!isIntegerIn(pin, 0, PIN_MAX - 1)) {
		fail(field, pin, "a GPIO number", DEVICE_DOCS);
	}
}

function validateBytesToRead(bytes: unknown, docs: string): void {
	if (!isIntegerIn(bytes, 1, 4096)) {
		fail("bytesToRead", bytes, "an integer in 1..4096", docs);
	}
}

/**
 * Validates a command payload with the exact rules the production sender
 * applies. Throws `invalid_argument` (with `docs`) on the first bad field.
 */
export function validateDeviceCommandPayload(
	command: Omit<DeviceCommand, "id">,
): void {
	const payload = (command.payload ?? {}) as Record<string, unknown>;
	switch (command.type) {
		case "set_gpio_state":
			validatePin(payload.pin);
			if (payload.state !== "high" && payload.state !== "low") {
				fail("state", payload.state, '"high" or "low"', DEVICE_DOCS);
			}
			return;
		case "set_pwm_state":
			validatePin(payload.pin);
			if (
				!Number.isFinite(payload.frequency) ||
				(payload.frequency as number) < 1 ||
				(payload.frequency as number) > 50_000_000
			) {
				fail(
					"frequency",
					payload.frequency,
					"a positive number in 1..50000000 Hz (typical: 1000–25000 for LEDs, 50 for servos)",
					DEVICE_DOCS,
				);
			}
			if (
				!Number.isFinite(payload.duty_cycle) ||
				(payload.duty_cycle as number) < 0 ||
				(payload.duty_cycle as number) > 1
			) {
				fail(
					"dutyCycle",
					payload.duty_cycle,
					"a number in 0..1 (NOT a percent - pass 0.5 for half, not 50)",
					DEVICE_DOCS,
				);
			}
			return;
		case "set_pin_config":
			validatePin(payload.pin);
			if (payload.mode !== "analog" && payload.mode !== "digital") {
				fail("mode", payload.mode, '"analog" or "digital"', DEVICE_DOCS);
			}
			if (
				payload.report_policy !== "interval" &&
				payload.report_policy !== "on_change"
			) {
				fail(
					"report_policy",
					payload.report_policy,
					'"interval" or "on_change"',
					DEVICE_DOCS,
				);
			}
			return;
		case "get_pin_state":
			validatePin(payload.pin);
			if (payload.mode !== "analog" && payload.mode !== "digital") {
				fail("mode", payload.mode, '"analog" or "digital"', DEVICE_DOCS);
			}
			return;
		case "i2c_scan":
			validateBus(payload.bus, I2C_DOCS);
			return;
		case "i2c_write":
			validateBus(payload.bus, I2C_DOCS);
			validateI2cAddress(payload.address, I2C_DOCS);
			validateHexBytes(payload.data, I2C_DOCS);
			return;
		case "i2c_read":
			validateBus(payload.bus, I2C_DOCS);
			validateI2cAddress(payload.address, I2C_DOCS);
			validateBytesToRead(payload.bytes_to_read, I2C_DOCS);
			if (
				payload.register_to_read !== undefined &&
				(typeof payload.register_to_read !== "string" ||
					!I2C_BYTE_RE.test(payload.register_to_read))
			) {
				fail(
					"registerToRead",
					payload.register_to_read,
					'a single-byte hex string like "0xD0", or omit',
					I2C_DOCS,
				);
			}
			return;
		case "i2c_configure":
			validateBus(payload.bus, I2C_DOCS);
			validatePin(payload.sda_pin, I2C_DOCS);
			validatePin(payload.scl_pin, I2C_DOCS);
			if (payload.frequency !== undefined) {
				if (
					!Number.isFinite(payload.frequency) ||
					(payload.frequency as number) < 1
				) {
					fail(
						"frequency",
						payload.frequency,
						"a positive number in Hz, or omit",
						I2C_DOCS,
					);
				}
			}
			return;
		case "i2c_batch_write":
			validateBus(payload.bus, I2C_DOCS);
			validateI2cAddress(payload.address, I2C_DOCS);
			if (!Array.isArray(payload.writes)) {
				fail(
					"writes",
					payload.writes,
					"an array of byte arrays (hex strings)",
					I2C_DOCS,
				);
			}
			for (const write of payload.writes) validateHexBytes(write, I2C_DOCS);
			return;
		case "display_update":
			validateBus(payload.bus, I2C_DOCS);
			validateI2cAddress(payload.address, I2C_DOCS);
			if (payload.controller !== "ssd1306" && payload.controller !== "sh1106") {
				fail(
					"controller",
					payload.controller,
					'"ssd1306" or "sh1106"',
					I2C_DOCS,
				);
			}
			if (
				!isIntegerIn(payload.width, 1, 1024) ||
				!isIntegerIn(payload.height, 1, 1024)
			) {
				fail(
					"width/height",
					[payload.width, payload.height],
					"integers in 1..1024",
					I2C_DOCS,
				);
			}
			return;
		case "configure_gpio_input_monitoring":
		case "configure_button":
			validatePin(payload.pin);
			validateOptionalMs(payload, "debounce_ms", 0, DEBOUNCE_MAX_MS);
			validateOptionalMs(payload, "double_click_ms", 0, DOUBLE_CLICK_MAX_MS);
			validateOptionalMs(
				payload,
				"long_press_ms",
				LONG_PRESS_MIN_MS,
				LONG_PRESS_MAX_MS,
			);
			if (
				payload.pressed !== undefined &&
				payload.pressed !== "high" &&
				payload.pressed !== "low"
			) {
				fail("pressed", payload.pressed, '"high" or "low"', DEVICE_DOCS);
			}
			if (
				payload.pull !== undefined &&
				payload.pull !== "up" &&
				payload.pull !== "down" &&
				payload.pull !== "none"
			) {
				fail("pull", payload.pull, '"up", "down", or "none"', DEVICE_DOCS);
			}
			return;
		case "watchdog_configure":
			if (
				!Number.isFinite(payload.timeout_ms) ||
				(payload.timeout_ms as number) < 1 ||
				(payload.timeout_ms as number) > 30_000
			) {
				fail(
					"timeoutMs",
					payload.timeout_ms,
					"a number in 1..30000 ms (a Pico uses 5000 to 8000)",
					DEVICE_DOCS,
				);
			}
			return;
		case "spi_configure":
			validateBus(payload.bus, SPI_DOCS);
			for (const key of [
				"clk_pin",
				"mosi_pin",
				"miso_pin",
				"cs_pin",
			] as const) {
				validatePin(payload[key], SPI_DOCS);
			}
			if (
				!Number.isFinite(payload.frequency) ||
				(payload.frequency as number) < 1 ||
				(payload.frequency as number) > 62_500_000
			) {
				fail(
					"frequency",
					payload.frequency,
					"a positive number in 1..62500000 Hz (typical: 1_000_000–10_000_000)",
					SPI_DOCS,
				);
			}
			if (![0, 1, 2, 3].includes(payload.mode as number)) {
				fail(
					"mode",
					payload.mode,
					"0, 1, 2, or 3 (CPOL/CPHA combinations)",
					SPI_DOCS,
				);
			}
			return;
		case "spi_transfer":
		case "spi_write":
			validateBus(payload.bus, SPI_DOCS);
			validateHexBytes(payload.data, SPI_DOCS);
			return;
		case "spi_read":
			validateBus(payload.bus, SPI_DOCS);
			validateBytesToRead(payload.bytes_to_read, SPI_DOCS);
			return;
		case "uart_configure":
			validateBus(payload.port, UART_DOCS);
			validatePin(payload.tx_pin, UART_DOCS);
			validatePin(payload.rx_pin, UART_DOCS);
			if (!isIntegerIn(payload.baud_rate, 50, 5_000_000)) {
				fail(
					"baudRate",
					payload.baud_rate,
					"an integer in 50..5000000 (typical: 9600, 115200)",
					UART_DOCS,
				);
			}
			if (
				payload.data_bits !== undefined &&
				![5, 6, 7, 8].includes(payload.data_bits as number)
			) {
				fail("dataBits", payload.data_bits, "5, 6, 7, or 8", UART_DOCS);
			}
			if (
				payload.stop_bits !== undefined &&
				payload.stop_bits !== 1 &&
				payload.stop_bits !== 2
			) {
				fail("stopBits", payload.stop_bits, "1 or 2", UART_DOCS);
			}
			if (
				payload.parity !== undefined &&
				payload.parity !== "none" &&
				payload.parity !== "even" &&
				payload.parity !== "odd"
			) {
				fail("parity", payload.parity, '"none", "even", or "odd"', UART_DOCS);
			}
			return;
		case "uart_write":
			validateBus(payload.port, UART_DOCS);
			validateHexBytes(payload.data, UART_DOCS);
			return;
		case "uart_read":
			validateBus(payload.port, UART_DOCS);
			validateBytesToRead(payload.bytes_to_read, UART_DOCS);
			if (
				payload.timeout_ms !== undefined &&
				// Same ceiling as the ESP32 firmware (MAX_UART_READ_TIMEOUT_MS):
				// a longer blocking read parks the device's single command
				// worker while the 5 s ack has already expired, so reject it
				// here instead of burning a round-trip on a command_error.
				(!Number.isFinite(payload.timeout_ms) ||
					(payload.timeout_ms as number) < 0 ||
					(payload.timeout_ms as number) > 10_000)
			) {
				fail(
					"timeoutMs",
					payload.timeout_ms,
					"a number in 0..10000 ms, or omit",
					UART_DOCS,
				);
			}
			return;
		case "uart_listen":
			validateBus(payload.port, UART_DOCS);
			if (typeof payload.enable !== "boolean") {
				fail("enable", payload.enable, "true or false", UART_DOCS);
			}
			validateOptionalMs(
				payload,
				"idle_ms",
				UART_IDLE_MIN_MS,
				UART_IDLE_MAX_MS,
			);
			if (payload.end !== undefined) {
				validateHexBytes(payload.end, UART_DOCS);
				const { length } = payload.end as string[];
				if (length < 1 || length > UART_END_MAX) {
					fail("end", payload.end, `1 to ${UART_END_MAX} bytes`, UART_DOCS);
				}
			} else if (payload.enable && payload.idle_ms === undefined) {
				fail("end", payload.end, "end or idle_ms", UART_DOCS);
			}
			return;
		case "pio_ws2812_configure":
			validatePin(payload.pin, WS2812_DOCS);
			if (!isIntegerIn(payload.num_leds, 1, 1024)) {
				fail("numLeds", payload.num_leds, "an integer in 1..1024", WS2812_DOCS);
			}
			return;
		case "pio_ws2812_update":
			if (!Array.isArray(payload.pixels)) {
				fail(
					"pixels",
					payload.pixels,
					"an array of [r, g, b] triplets, e.g. [[255, 0, 0], [0, 255, 0]]",
					WS2812_DOCS,
				);
			}
			for (let i = 0; i < payload.pixels.length; i++) {
				validatePixel(payload.pixels[i], i, WS2812_DOCS);
			}
			return;
		case "onewire_search":
			validateSensorPin(payload.pin, SENSOR_DOCS);
			return;
		case "onewire_read_temp":
			validateSensorPin(payload.pin, SENSOR_DOCS);
			if (
				payload.rom !== undefined &&
				(typeof payload.rom !== "string" || !ONEWIRE_ROM_RE.test(payload.rom))
			) {
				fail(
					"rom",
					payload.rom,
					'16 uppercase hex characters, e.g. "28FF641E8D3C4A41" (omit it to use Skip ROM)',
					SENSOR_DOCS,
				);
			}
			return;
		case "dht_read":
			validateSensorPin(payload.pin, SENSOR_DOCS);
			if (payload.model !== "dht11" && payload.model !== "dht22") {
				fail("model", payload.model, '"dht11" or "dht22"', SENSOR_DOCS);
			}
			return;
		case "counter_configure":
			validateCounterPin("pin", payload.pin);
			if (payload.pin_b !== undefined) {
				validateCounterPin("pinB", payload.pin_b);
				if (payload.pin_b === payload.pin) {
					fail("pinB", payload.pin_b, "another pin than pin", DEVICE_DOCS);
				}
			}
			if (!["rising", "falling", "both"].includes(payload.edge as string)) {
				fail(
					"edge",
					payload.edge,
					'"rising", "falling" or "both"',
					DEVICE_DOCS,
				);
			}
			if (!["up", "down", "none"].includes(payload.pull as string)) {
				fail("pull", payload.pull, '"up", "down" or "none"', DEVICE_DOCS);
			}
			if (!isIntegerIn(payload.debounce_us, 0, COUNTER_MAX_DEBOUNCE_US)) {
				fail(
					"debounceUs",
					payload.debounce_us,
					`an integer in 0..${COUNTER_MAX_DEBOUNCE_US}`,
					DEVICE_DOCS,
				);
			}
			return;
		case "deep_sleep":
			if (!isIntegerIn(payload.seconds, 1, DEEP_SLEEP_MAX_SECONDS)) {
				fail(
					"seconds",
					payload.seconds,
					`an integer in 1..${DEEP_SLEEP_MAX_SECONDS} (one week)`,
					DEVICE_DOCS,
				);
			}
			return;
		case "counter_read":
			validateCounterPin("pin", payload.pin);
			return;
		case "configure_failsafe": {
			if (!isIntegerIn(payload.timeout_ms, FAILSAFE_MIN_MS, FAILSAFE_MAX_MS)) {
				fail(
					"timeoutMs",
					payload.timeout_ms,
					`an integer in ${FAILSAFE_MIN_MS}..${FAILSAFE_MAX_MS}`,
					DEVICE_DOCS,
				);
			}
			const outputs = payload.outputs;
			if (!Array.isArray(outputs) || outputs.length > FAILSAFE_MAX_OUTPUTS) {
				fail(
					"outputs",
					outputs,
					`up to ${FAILSAFE_MAX_OUTPUTS} pins with their state`,
					DEVICE_DOCS,
				);
			}
			for (const output of outputs as unknown[]) {
				const { pin, state } = (output ?? {}) as Record<string, unknown>;
				validatePin(pin);
				if (state !== "high" && state !== "low") {
					fail(`state of pin ${pin}`, state, '"high" or "low"', DEVICE_DOCS);
				}
			}
			return;
		}
		case "configure_local_rules": {
			const { rules } = payload;
			if (!Array.isArray(rules) || rules.length > LOCAL_RULES_MAX) {
				fail("rules", rules, `up to ${LOCAL_RULES_MAX} rules`, DEVICE_DOCS);
			}
			for (const [index, rule] of (rules as unknown[]).entries()) {
				validateLocalRule(rule, index);
			}
			return;
		}
		case "configure_offline_readings": {
			const { readings } = payload;
			if (!isIntegerIn(payload.every_s, 1, OFFLINE_MAX_EVERY_S)) {
				fail(
					"everySeconds",
					payload.every_s,
					`an integer in 1..${OFFLINE_MAX_EVERY_S}`,
					OFFLINE_DOCS,
				);
			}
			if (!Array.isArray(readings) || readings.length > OFFLINE_READINGS_MAX) {
				fail(
					"readings",
					readings,
					`up to ${OFFLINE_READINGS_MAX} readings`,
					OFFLINE_DOCS,
				);
			}
			for (const reading of readings as unknown[]) {
				validateOfflineReading(reading);
			}
			return;
		}
		case "get_temperature":
		case "watchdog_feed":
		case "reboot":
			return;
	}
}
