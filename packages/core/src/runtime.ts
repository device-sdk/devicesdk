import type { DeviceCommand } from "./commands.js";
import type { DeviceResponse } from "./responses.js";

/**
 * Per-device key/value storage. Persists across reconnects, deploys, and reboots.
 * Values are JSON-serialized; keys are strings.
 *
 * Scope: a single device. To share state across devices, use inter-device RPC
 * (`this.env.DEVICES["other-id"].method()`) or persist to your own backend.
 *
 * @see https://docs.devicesdk.com/concepts/entrypoints/
 */
export interface KVInterface {
	/**
	 * Read a previously stored value. Returns `undefined` if the key doesn't exist.
	 * @example
	 * const last = await this.env.DEVICE.kv.get<number>("last_temp");
	 * if (last !== undefined) console.log(`Previous reading: ${last}°C`);
	 */
	get<T = unknown>(key: string): Promise<T | undefined>;
	/**
	 * Store a value under the given key. Overwrites any existing value.
	 * The value is serialized as JSON, so it must be JSON-safe.
	 *
	 * Limits: keys are at most 128 characters and serialized values at most
	 * 64 KB. A write outside those bounds throws instead of being stored.
	 * @example
	 * await this.env.DEVICE.kv.put("last_temp", 21.4);
	 * await this.env.DEVICE.kv.put("config", { mode: "auto", target: 22 });
	 */
	put<T>(key: string, value: T): Promise<void>;
	/**
	 * Remove a key. Returns `true` if the key existed, `false` otherwise.
	 */
	delete(key: string): Promise<boolean>;
}

/**
 * Project-scoped environment variables. Set with `devicesdk env set KEY=VALUE`,
 * read here at runtime. Values are returned as strings; cast/parse if you need
 * a number or JSON. Keys must match `[A-Z][A-Z0-9_]{0,63}` (see `ENV_VAR_KEY_REGEX`).
 *
 * @see https://docs.devicesdk.com/concepts/env-vars/
 */
export interface EnvVarsInterface {
	/**
	 * Read a single env var. Returns `undefined` if not set.
	 * @example
	 * const url = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
	 * if (!url) throw new Error("Set DISCORD_WEBHOOK_URL with `devicesdk env set`");
	 */
	get(key: string): Promise<string | undefined>;
	/**
	 * Read every env var as a single map. Useful for debugging; prefer `get` for
	 * known keys.
	 */
	getAll(): Promise<Record<string, string>>;
}

/**
 * The runtime environment your `DeviceEntrypoint` subclass receives as `this.env`.
 * Generic over `ProjectDevices` so inter-device RPC is type-checked. The CLI
 * regenerates `ProjectDevices` from your `devicesdk.ts` config on every build.
 *
 * @see https://docs.devicesdk.com/concepts/entrypoints/
 */
export type UserWorkerEnv<ProjectDevices = Record<string, never>> = {
	/** Hardware control + per-device KV. See {@link DeviceSenderInterface}. */
	DEVICE: DeviceSenderInterface;
	/** Other devices in this project, keyed by their slug. Methods return Promises. */
	DEVICES: ProjectDevices;
	/** Project-scoped secrets and config. See {@link EnvVarsInterface}. */
	VARS: EnvVarsInterface;
};

/** How a counter counts. See {@link DeviceSenderInterface.configureCounter}. */
export interface CounterOptions {
	/** Which change of the pin counts. Default `"falling"`. */
	edge?: "rising" | "falling" | "both";
	/** Resistor inside the chip. Default `"up"`. */
	pull?: "up" | "down" | "none";
	/**
	 * A contact bounces when it closes and opens. Changes count only after the
	 * pin was quiet for this long: 0 (default, for electronic sensors) to 100000.
	 */
	debounceUs?: number;
	/**
	 * Second pin of a quadrature encoder. The count then goes up in one direction
	 * and down in the other, four steps per cycle; `edge` and `debounceUs` do not
	 * apply.
	 */
	pinB?: number;
}

export interface CounterReading {
	count: number;
	/** Time since the count was zero, measured by the board. */
	elapsedMs: number;
}

export interface ServoOptions {
	/** Pulse at 0 degrees, in microseconds. Default 544. */
	minUs?: number;
	/** Pulse at 180 degrees, in microseconds. Default 2400. */
	maxUs?: number;
}

export interface LocalRule {
	when:
		| {
				pin: number;
				/**
				 * `"high"` and `"low"`: the input gets this level, or has it when the
				 * board starts. The others are the events of a button.
				 */
				event: "high" | "low" | "click" | "double_click" | "long_press";
				/** Resistor inside the chip. Default: `"up"`, for a button to GND. */
				pull?: "up" | "down" | "none";
		  }
		/** The analog value, from 0 to 4095, goes above the number. Read every second. */
		| { pin: number; above: number }
		/** The analog value goes below the number. */
		| { pin: number; below: number };
	set: {
		pin: number;
		state: "high" | "low" | "toggle";
		/** Then the output goes to the other state. Up to 86400000 (one day). */
		forMs?: number;
	};
	/** Only while the board has no connection to the server. Default: `false`. */
	onlyOffline?: boolean;
}

/** A sensor that the board reads by itself. See `setOfflineReadings`. */
export type OfflineReading = (
	| { read: "chip_temperature" }
	| { read: "analog" | "digital" | "counter"; pin: number }
	| { read: "ds18b20"; pin: number; rom?: string }
	| {
			read: "dht_celsius" | "dht_humidity";
			pin: number;
			model: "dht11" | "dht22";
	  }
) & {
	/** The value is `reading * scale + offset`. Default: 1 and 0. */
	scale?: number;
	offset?: number;
};

/** Where a message ends. A message also ends at 256 bytes. Default: `{ end: "\n" }`. */
export interface UartListenOptions {
	/** Text, or up to 4 bytes such as `["0xFF", "0xFF"]`. It is not in the message. */
	end?: string | string[];
	/** A silence this long, from 5 to 10000. For modules without an end marker. */
	idleMs?: number;
}

export interface ButtonOptions {
	/** Resistor inside the chip. `"up"` (default) for a button to GND, `"down"` for one to 3.3 V. */
	pull?: "up" | "down" | "none";
	/** Level of a pressed button. Default: `"high"` with `pull: "down"`, otherwise `"low"`. */
	pressed?: "high" | "low";
	/** Ignore changes shorter than this, from 0 to 1000. Default: 10. */
	debounceMs?: number;
	/**
	 * Longest time between the two clicks, up to 2000. Default: 300. A click
	 * arrives only after this time; with `0` it arrives at once, and there are no
	 * double clicks.
	 */
	doubleClickMs?: number;
	/** How long to hold for a long press, from 100 to 30000. Default: 600. */
	longPressMs?: number;
}

/**
 * The hardware-control surface for the current device, exposed as `this.env.DEVICE`.
 *
 * Pin numbers are GPIO numbers as labeled on the board. Most boards expose a
 * **virtual pin 99** that maps to the onboard LED - use it instead of guessing
 * the chip-specific GPIO so your code is portable across Pico W, ESP32-C3, and
 * ESP32-C61.
 *
 * Async methods that return `void` do not wait for the device to ack. Methods
 * returning {@link DeviceResponse} send a command and wait for the matching
 * response event. There is no offline command queue: if the device is not
 * connected, void methods throw a "Device not connected" error and
 * response-awaiting methods reject.
 *
 * @see https://docs.devicesdk.com/concepts/device-api/
 */
export interface DeviceSenderInterface {
	/**
	 * Send an arbitrary {@link DeviceCommand} without waiting for a response.
	 * Prefer the typed convenience methods below - use this only for custom
	 * command types not yet wrapped.
	 *
	 * Throws if the device is currently offline - commands are not queued.
	 */
	sendCommand(command: Omit<DeviceCommand, "id">): Promise<void>;

	/**
	 * Send a command and wait for the device's matching response event.
	 * Prefer the typed convenience methods below.
	 *
	 * Rejects if the device is currently offline - commands are not queued.
	 */
	sendCommandAndWait<T extends DeviceCommand>(
		command: Omit<T, "id">,
	): Promise<DeviceResponse>;

	/**
	 * Soft-reboot the device. The connection drops and the device reconnects on
	 * its own. Commands sent while the device is offline throw/reject (there is
	 * no queue), so do not chain commands after this - handle the rejection or
	 * retry from a cron or the `onDeviceConnect` hook.
	 */
	reboot(): Promise<void>;

	/**
	 * Drive a GPIO output pin high or low.
	 *
	 * @param pin GPIO number on the device. **Use `99` for the onboard LED**
	 *   (Pico W, Pico 2 W, ESP32-C3 DevKitM-1, ESP32-C61 DevKitC-1). Pico W GPIOs
	 *   are 0–22, 26–28; ESP32 ranges depend on chip.
	 * @param state `"high"` or `"low"` - string literal, not boolean.
	 * @example
	 * // Turn on the onboard LED
	 * await this.env.DEVICE.setGpioState(99, "high");
	 */
	setGpioState(pin: number, state: "high" | "low"): Promise<void>;

	/**
	 * Drive a PWM output pin.
	 *
	 * @param pin GPIO number capable of PWM. On Pico, every GPIO is PWM-capable.
	 * @param frequency PWM frequency in Hz. Typical: 1000–25000 for LEDs, 50 for servos.
	 *   Pins can have different frequencies: up to four at a time on the ESP32; on
	 *   the Pico, the two pins of a pair (0 and 1, 2 and 3, ...) share one.
	 * @param dutyCycle Duty cycle in the range **0..1** (0 = always off, 1 = always on).
	 *   Pass `0.5` for half brightness, *not* `50`.
	 * @example
	 * // 50% brightness on GPIO 16, 1 kHz PWM
	 * await this.env.DEVICE.setPwmState(16, 1000, 0.5);
	 */
	setPwmState(pin: number, frequency: number, dutyCycle: number): Promise<void>;

	/**
	 * Move a hobby servo to an angle from 0 to 180. It holds the position until
	 * the next call; `setPwmState(pin, 50, 0)` releases it.
	 *
	 * @example
	 * await this.env.DEVICE.setServo(5, 90);
	 */
	setServo(pin: number, angle: number, options?: ServoOptions): Promise<void>;

	/**
	 * Read a single GPIO/ADC value once. Resolves with a `pin_state_update` event
	 * whose `payload.value` type depends on `mode`: `"high" | "low"` for digital,
	 * a number 0..4095 for analog (Pico ADC).
	 *
	 * @param pin GPIO number. ADC-capable pins on Pico are 26, 27, 28.
	 * @param mode `"digital"` for high/low; `"analog"` for ADC reads.
	 * @example
	 * const result = await this.env.DEVICE.getPinState(26, "analog");
	 * if (result.type === "pin_state_update" && result.payload.mode === "analog") {
	 *   const voltage = (result.payload.value / 4095) * 3.3;
	 * }
	 */
	getPinState(pin: number, mode: "analog" | "digital"): Promise<DeviceResponse>;

	/**
	 * Scan an I2C bus for connected devices. Returns an `i2c_scan_result` event
	 * with the list of responding addresses (as 7-bit hex strings like `"0x3C"`).
	 *
	 * Configure the bus first with {@link i2cConfigure} unless you're using the
	 * default pins for the device's primary bus.
	 */
	i2cScan(bus: number): Promise<DeviceResponse>;

	/**
	 * Write bytes to an I2C device.
	 *
	 * @param bus I2C bus number (0 or 1 on Pico).
	 * @param address 7-bit I2C address as a hex string, e.g. `"0x3C"`.
	 * @param data Array of single bytes as hex strings, e.g. `["0xAE", "0xD5"]`.
	 *   Each entry is one byte; do not pack multiple bytes into one string.
	 */
	i2cWrite(bus: number, address: string, data: string[]): Promise<void>;

	/**
	 * Read bytes from an I2C device. If `registerToRead` is given, the runtime
	 * issues a write of that register byte before reading. Resolves with an
	 * `i2c_read_result` event whose `payload.data` is an array of hex byte strings.
	 *
	 * @param address 7-bit I2C address as a hex string, e.g. `"0x76"`.
	 * @param registerToRead Optional register byte as a hex string, e.g. `"0xD0"`.
	 * @example
	 * const result = await this.env.DEVICE.i2cRead(0, "0x76", 1, "0xD0");
	 * // BME280 chip ID register; result.payload.data[0] should be "0x60"
	 */
	i2cRead(
		bus: number,
		address: string,
		bytesToRead: number,
		registerToRead?: string,
	): Promise<DeviceResponse>;

	/**
	 * Enable or disable per-pin input monitoring. When enabled, the firmware
	 * emits a `gpio_state_changed` event each time the pin transitions, which
	 * arrives in `onMessage`.
	 *
	 * @param pull Internal pull resistor: `"up"` for buttons against ground,
	 *   `"down"` for buttons against 3.3V, `"none"` to leave floating (rare).
	 * @param debounceMs Ignore changes shorter than this, from 0 to 1000. Default: 10.
	 * @example
	 * await this.env.DEVICE.configureGpioInputMonitoring(20, true, "up");
	 */
	configureGpioInputMonitoring(
		pin: number,
		enable: boolean,
		pull?: "up" | "down" | "none",
		debounceMs?: number,
	): Promise<void>;

	/**
	 * Watch a push button. Clicks, double clicks and long presses arrive in
	 * `onMessage` as `button_event`. To stop, call
	 * `configureGpioInputMonitoring(pin, false)`.
	 *
	 * @example
	 * await this.env.DEVICE.configureButton(20);
	 * // in onMessage:
	 * if (message.type === "button_event" && message.payload.event === "click") {}
	 */
	configureButton(pin: number, options?: ButtonOptions): Promise<void>;

	/**
	 * Read the device's onboard temperature sensor. Resolves with a
	 * `temperature_result` event whose `payload.celsius` is a degrees-C number.
	 * Typically less accurate than an external sensor (BME280, DS18B20, etc.).
	 *
	 * @example
	 * const r = await this.env.DEVICE.getTemperature();
	 * if (r.type === "temperature_result") console.log(`${r.payload.celsius}°C`);
	 */
	getTemperature(): Promise<DeviceResponse>;

	/**
	 * Configure the hardware watchdog. On an ESP32, call {@link watchdogFeed}
	 * within `timeoutMs` or the board restarts. The Pico has its own watchdog that
	 * the firmware feeds: there, this only changes the timeout.
	 *
	 * @param timeoutMs ESP32: 1000 to 30000. Pico: moved into 5000 to 8000.
	 */
	watchdogConfigure(timeoutMs: number, enable: boolean): Promise<void>;

	/** Pet the watchdog to reset its countdown. Call before `timeoutMs` elapses. */
	watchdogFeed(): Promise<void>;

	/**
	 * Choose the state of some outputs for when the board loses the server: after
	 * `timeoutMs` without a connection, the board sets them by itself. Without
	 * this, an output keeps its last state for as long as the server is away.
	 *
	 * Call it from `onDeviceConnect`: the board forgets it when it restarts. When
	 * the server is back the outputs stay as they are until the script sets them.
	 *
	 * @param timeoutMs From 1000 (1 s) to 86400000 (one day).
	 * @param outputs Up to 16 pins. `{}` turns the fail-safe off.
	 *
	 * @example
	 * // Heater and pump off after 30 seconds without the server.
	 * await this.env.DEVICE.configureFailsafe(30_000, { 4: "low", 5: "low" });
	 */
	configureFailsafe(
		timeoutMs: number,
		outputs: Record<number, "high" | "low">,
	): Promise<void>;

	/**
	 * Give the board rules that it follows by itself, without this script: they
	 * work while the server or the Wi-Fi is down, and after a power cut. Call it
	 * from `onDeviceConnect`. The board saves the rules; a script that does not
	 * call it removes them.
	 *
	 * When a rule sets an output, `onMessage` gets a `local_rule` message.
	 *
	 * @param rules Up to 16. They replace the ones before.
	 * @example
	 * // The button on pin 4 toggles the relay on pin 5.
	 * await this.env.DEVICE.setLocalRules([
	 *   { when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } },
	 * ]);
	 */
	setLocalRules(rules: LocalRule[]): Promise<void>;

	/**
	 * Let the board read sensors by itself while it has no server. It keeps the
	 * readings in its flash memory, also after a power cut, and sends them when
	 * the server is back. They go to the state history with the time of each one,
	 * not to `onMessage`. Call it from `onDeviceConnect`; a script that does not
	 * call it stops them.
	 *
	 * @param everySeconds From 1 to 86400.
	 * @param readings Up to 8, by entity id. They replace the ones before.
	 * @example
	 * await this.env.DEVICE.setOfflineReadings(300, {
	 *   temperature: { read: "ds18b20", pin: 4 },
	 *   soil: { read: "analog", pin: 3, scale: 100 / 4095 },
	 * });
	 */
	setOfflineReadings(
		everySeconds: number,
		readings: Record<string, OfflineReading>,
	): Promise<void>;

	/** Configure an SPI bus. See `mode` for clock polarity/phase semantics. */
	spiConfigure(
		bus: number,
		clkPin: number,
		mosiPin: number,
		misoPin: number,
		csPin: number,
		frequency: number,
		mode: 0 | 1 | 2 | 3,
	): Promise<void>;

	/** Full-duplex SPI exchange: write `data` while reading the same number of bytes. */
	spiTransfer(bus: number, data: string[]): Promise<DeviceResponse>;

	/** Half-duplex SPI write. */
	spiWrite(bus: number, data: string[]): Promise<void>;

	/** Half-duplex SPI read of `bytesToRead` bytes. */
	spiRead(bus: number, bytesToRead: number): Promise<DeviceResponse>;

	/** Configure a UART port. Defaults: 8 data bits, 1 stop bit, no parity. */
	uartConfigure(
		port: number,
		txPin: number,
		rxPin: number,
		baudRate: number,
		dataBits?: 5 | 6 | 7 | 8,
		stopBits?: 1 | 2,
		parity?: "none" | "even" | "odd",
	): Promise<void>;

	/** Write bytes to a UART port. */
	uartWrite(port: number, data: string[]): Promise<void>;

	/**
	 * Listen to a UART port: each message arrives in `onMessage` as `uart_data`,
	 * without `uartRead`. Call it after `uartConfigure`, which stops it.
	 *
	 * @example
	 * await this.env.DEVICE.uartListen(1); // one message for each line of text
	 * // in onMessage:
	 * if (message.type === "uart_data") console.log(message.payload.text);
	 */
	uartListen(port: number, options?: UartListenOptions): Promise<void>;

	/** Stop {@link uartListen}, for example to use `uartRead` again. */
	uartStopListening(port: number): Promise<void>;

	/** Read up to `bytesToRead` bytes from a UART port, blocking up to `timeoutMs`. */
	uartRead(
		port: number,
		bytesToRead: number,
		timeoutMs?: number,
	): Promise<DeviceResponse>;

	/**
	 * Configure a WS2812 (NeoPixel) strip, on a Pico or an ESP32. Call once at
	 * startup, then drive the strip with {@link pioWs2812Update}. Limits per board:
	 * [Addressable LEDs guide](https://docs.devicesdk.com/guides/addressable-leds/).
	 *
	 * @example
	 * await this.env.DEVICE.pioWs2812Configure(2, 30); // 30 LEDs on GP2
	 */
	pioWs2812Configure(pin: number, numLeds: number): Promise<void>;

	/**
	 * Update the WS2812 strip with one [r, g, b] triplet per LED. Each channel
	 * is 0–255. Sends all pixels in one frame; cheap to call at 30+ Hz.
	 *
	 * @example
	 * // Solid red on a 30-LED strip
	 * const red: [number, number, number][] = Array.from({ length: 30 }, () => [255, 0, 0]);
	 * await this.env.DEVICE.pioWs2812Update(red);
	 */
	pioWs2812Update(pixels: [number, number, number][]): Promise<void>;

	/**
	 * Enumerate the 64-bit ROM codes of every DS18B20 on the OneWire bus
	 * attached to `pin`. Resolves with an `onewire_search_result` whose
	 * `payload.roms` holds up to 8 uppercase 16-hex-character codes.
	 *
	 * Wiring: data to `pin`, a 4.7 kOhm pull-up from data to 3V3, and VDD to
	 * 3V3 (parasite power is not supported). Several sensors can share one pin.
	 *
	 * @example
	 * const r = await this.env.DEVICE.onewireSearch(4);
	 * if (r.type === "onewire_search_result") console.log(r.payload.roms);
	 */
	onewireSearch(pin: number): Promise<DeviceResponse>;

	/**
	 * Read one DS18B20 temperature. Omit `rom` when a single sensor sits on the
	 * bus (Skip ROM); pass a code from {@link onewireSearch} to address one
	 * sensor on a multi-drop bus. Resolves with an `onewire_temp_result`.
	 *
	 * The 12-bit conversion takes ~750 ms, during which the firmware is busy.
	 * `pin` must be an integer in 0..28 on every supported platform.
	 * `pin` must be an integer in 0..28 on every supported platform.
	 *
	 * @param rom 16 uppercase hex characters, e.g. "28FF641E8D3C4A41".
	 *
	 * @example
	 * const r = await this.env.DEVICE.onewireReadTemperature(4);
	 * if (r.type === "onewire_temp_result") console.log(`${r.payload.celsius}°C`);
	 */
	onewireReadTemperature(pin: number, rom?: string): Promise<DeviceResponse>;

	/**
	 * Read temperature and relative humidity from a DHT11 or DHT22 (AM2302) on
	 * `pin`. Resolves with a `dht_read_result`.
	 *
	 * These sensors cannot be read more often than once every 2 seconds; the
	 * firmware rejects faster reads with a `command_error`. Wiring: data to
	 * `pin` with a 10 kOhm pull-up to 3V3.
	 *
	 * @example
	 * const r = await this.env.DEVICE.dhtRead(15, "dht22");
	 * if (r.type === "dht_read_result") {
	 *   console.log(`${r.payload.celsius}C ${r.payload.humidity_pct}%`);
	 * }
	 */
	dhtRead(pin: number, model: "dht11" | "dht22"): Promise<DeviceResponse>;

	/**
	 * Turn the board off for some seconds, up to a week, to run on a battery.
	 * ESP32 only. Then it starts again and `onDeviceConnect` runs, so take the
	 * readings there. Crons do not run while the board sleeps, and the pins lose
	 * their state.
	 *
	 * With "Keep awake" on in the device settings, this does nothing.
	 *
	 * @example
	 * async onDeviceConnect() {
	 *   const reading = await this.env.DEVICE.dhtRead(4, "dht22");
	 *   if (reading.type === "dht_read_result") {
	 *     await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
	 *   }
	 *   await this.env.DEVICE.deepSleep(600);
	 * }
	 */
	deepSleep(seconds: number): Promise<void>;

	/**
	 * Count the pulses of a pin on the board itself: a flow meter, an energy
	 * meter, a rain gauge. No pulse is lost while the script does something else
	 * or the server is away. With `pinB`, count the steps of a quadrature encoder.
	 *
	 * Call it from `onDeviceConnect`. After a reconnect the count goes on; after a
	 * restart of the board it starts at zero.
	 *
	 * @example
	 * // A reed switch between the pin and GND.
	 * await this.env.DEVICE.configureCounter(4, { debounceUs: 5000 });
	 */
	configureCounter(pin: number, options?: CounterOptions): Promise<void>;

	/**
	 * Read a counter. `reset` starts it again from zero without losing a pulse
	 * in between.
	 *
	 * @example
	 * const { count, elapsedMs } = await this.env.DEVICE.readCounter(4, { reset: true });
	 * const litresPerMinute = (count / 450) * (60_000 / elapsedMs);
	 */
	readCounter(
		pin: number,
		options?: { reset?: boolean },
	): Promise<CounterReading>;

	/** Per-device key/value storage. See {@link KVInterface}. */
	kv: KVInterface;

	/**
	 * Append a structured log entry visible in `devicesdk logs --tail` and the
	 * dashboard. Prefer plain `console.log/info/warn/error` - those are captured
	 * automatically. Use this when you need to control the level explicitly.
	 */
	persistLog(level: string, message: string): Promise<void>;

	/**
	 * Emit a structured state event to real-time watchers (dashboard, Home
	 * Assistant). Use this to expose custom telemetry - ADC readings, computed
	 * values, sensor outputs - as entities in external integrations.
	 *
	 * `entityId` must match a declaration in `devicesdk.ts` under `ha.entities`
	 * for it to surface in Home Assistant.
	 *
	 * @example
	 * // Declare in devicesdk.ts:
	 * //   ha: { entities: [{ entity_id: "soil_moisture", type: "sensor", source: "user", unit: "%", name: "Soil moisture" }] }
	 * await this.env.DEVICE.emitState("soil_moisture", 42);
	 *
	 * @see https://docs.devicesdk.com/concepts/emit-state/
	 */
	emitState(entityId: string, value: unknown): Promise<void>;
}

// Props passed to the DeviceSender entrypoint
export interface DeviceSenderProps {
	projectId: string;
	deviceId: string;
}

export type Content = Record<string, never>;
