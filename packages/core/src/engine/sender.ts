import { toHexBytes } from "../bytes.js";
import type { DeviceCommand, DeviceCommandType } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import type {
	ButtonOptions,
	CounterOptions,
	CounterReading,
	DeviceSenderInterface,
	KVInterface,
	LocalRule,
	OfflineReading,
	ServoOptions,
	UartListenOptions,
} from "../runtime.js";
import { validateServo } from "../validation.js";

/**
 * Host callbacks the DEVICE sender needs. The engine implements them; the
 * transport, validators, capability gate and command timeouts stay identical
 * across server, harness and CLI dev.
 */
export interface SenderHost {
	assertSupported(type: DeviceCommandType): void;
	send(command: Omit<DeviceCommand, "id">): Promise<void>;
	sendAndWait(command: Omit<DeviceCommand, "id">): Promise<DeviceResponse>;
	kvGet<T>(key: string): Promise<T | undefined>;
	kvPut<T>(key: string, value: T): Promise<void>;
	kvDelete(key: string): Promise<boolean>;
	persistLog(level: string, message: string): void;
	emitState(entityId: string, value: unknown): void;
}

/**
 * `this.env.DEVICE` for user scripts. Thin: every command funnels through the
 * host, which validates the full payload (core/validation), gates on the
 * firmware capability list and assigns the id.
 */
export class EngineDeviceSender implements DeviceSenderInterface {
	readonly kv: KVInterface;

	constructor(private readonly host: SenderHost) {
		this.kv = {
			get: <T = unknown>(key: string) => host.kvGet<T>(key),
			put: <T>(key: string, value: T) => host.kvPut(key, value),
			delete: (key: string) => host.kvDelete(key),
		};
	}

	sendCommand(command: Omit<DeviceCommand, "id">): Promise<void> {
		return this.host.send(command);
	}

	sendCommandAndWait<T extends DeviceCommand>(
		command: Omit<T, "id">,
	): Promise<DeviceResponse> {
		return this.host.sendAndWait(command);
	}

	async reboot(): Promise<void> {
		await this.sendCommand({ type: "reboot", payload: {} });
	}

	async deepSleep(seconds: number): Promise<void> {
		// Wait for the board: the commands before this one ran by then.
		await this.sendCommandAndWait({ type: "deep_sleep", payload: { seconds } });
	}

	async setGpioState(pin: number, state: "high" | "low"): Promise<void> {
		await this.sendCommand({ type: "set_gpio_state", payload: { pin, state } });
	}

	async setPwmState(
		pin: number,
		frequency: number,
		dutyCycle: number,
	): Promise<void> {
		await this.sendCommand({
			type: "set_pwm_state",
			payload: { pin, frequency, duty_cycle: dutyCycle },
		});
	}

	async setServo(
		pin: number,
		angle: number,
		{ minUs = 544, maxUs = 2400 }: ServoOptions = {},
	): Promise<void> {
		validateServo(angle, minUs, maxUs);
		const pulseUs = minUs + ((maxUs - minUs) * angle) / 180;
		await this.setPwmState(pin, 50, pulseUs / 20_000);
	}

	getPinState(
		pin: number,
		mode: "analog" | "digital",
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "get_pin_state",
			payload: { pin, mode },
		});
	}

	i2cScan(bus: number): Promise<DeviceResponse> {
		return this.sendCommandAndWait({ type: "i2c_scan", payload: { bus } });
	}

	async i2cWrite(bus: number, address: string, data: string[]): Promise<void> {
		await this.sendCommand({
			type: "i2c_write",
			payload: { bus, address, data },
		});
	}

	i2cRead(
		bus: number,
		address: string,
		bytesToRead: number,
		registerToRead?: string,
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "i2c_read",
			payload: {
				bus,
				address,
				bytes_to_read: bytesToRead,
				register_to_read: registerToRead,
			},
		});
	}

	async configureGpioInputMonitoring(
		pin: number,
		enable: boolean,
		pull: "up" | "down" | "none" = "up",
		debounceMs?: number,
	): Promise<void> {
		await this.sendCommand({
			type: "configure_gpio_input_monitoring",
			payload: { pin, enable, pull, debounce_ms: debounceMs },
		});
	}

	async configureButton(
		pin: number,
		options: ButtonOptions = {},
	): Promise<void> {
		// The board can refuse a pin: this must not fail silently.
		await this.sendCommandAndWait({
			type: "configure_button",
			payload: {
				pin,
				pull: options.pull ?? "up",
				pressed: options.pressed,
				debounce_ms: options.debounceMs,
				double_click_ms: options.doubleClickMs,
				long_press_ms: options.longPressMs,
			},
		});
	}

	getTemperature(): Promise<DeviceResponse> {
		return this.sendCommandAndWait({ type: "get_temperature", payload: {} });
	}

	async watchdogConfigure(timeoutMs: number, enable: boolean): Promise<void> {
		await this.sendCommand({
			type: "watchdog_configure",
			payload: { timeout_ms: timeoutMs, enable },
		});
	}

	async watchdogFeed(): Promise<void> {
		await this.sendCommand({ type: "watchdog_feed", payload: {} });
	}

	async configureFailsafe(
		timeoutMs: number,
		outputs: Record<number, "high" | "low">,
	): Promise<void> {
		// The board can refuse a pin: this must not fail silently.
		await this.sendCommandAndWait({
			type: "configure_failsafe",
			payload: {
				timeout_ms: timeoutMs,
				outputs: Object.entries(outputs).map(([pin, state]) => ({
					pin: Number(pin),
					state,
				})),
			},
		});
	}

	async setLocalRules(rules: LocalRule[]): Promise<void> {
		// The board can refuse a pin: this must not fail silently.
		await this.sendCommandAndWait({
			type: "configure_local_rules",
			payload: {
				rules: rules.map(({ when, set, onlyOffline }) => ({
					when,
					set: { pin: set.pin, state: set.state, for_ms: set.forMs },
					only_offline: onlyOffline,
				})),
			},
		});
	}

	async setOfflineReadings(
		everySeconds: number,
		readings: Record<string, OfflineReading>,
	): Promise<void> {
		// The board can refuse a pin: this must not fail silently.
		await this.sendCommandAndWait({
			type: "configure_offline_readings",
			payload: {
				every_s: everySeconds,
				readings: Object.entries(readings).map(([entityId, reading]) => ({
					entity_id: entityId,
					...reading,
				})),
			},
		});
	}

	async spiConfigure(
		bus: number,
		clkPin: number,
		mosiPin: number,
		misoPin: number,
		csPin: number,
		frequency: number,
		mode: 0 | 1 | 2 | 3,
	): Promise<void> {
		await this.sendCommand({
			type: "spi_configure",
			payload: {
				bus,
				clk_pin: clkPin,
				mosi_pin: mosiPin,
				miso_pin: misoPin,
				cs_pin: csPin,
				frequency,
				mode,
			},
		});
	}

	spiTransfer(bus: number, data: string[]): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "spi_transfer",
			payload: { bus, data },
		});
	}

	async spiWrite(bus: number, data: string[]): Promise<void> {
		await this.sendCommand({ type: "spi_write", payload: { bus, data } });
	}

	spiRead(bus: number, bytesToRead: number): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "spi_read",
			payload: { bus, bytes_to_read: bytesToRead },
		});
	}

	async uartConfigure(
		port: number,
		txPin: number,
		rxPin: number,
		baudRate: number,
		dataBits?: 5 | 6 | 7 | 8,
		stopBits?: 1 | 2,
		parity?: "none" | "even" | "odd",
	): Promise<void> {
		await this.sendCommand({
			type: "uart_configure",
			payload: {
				port,
				tx_pin: txPin,
				rx_pin: rxPin,
				baud_rate: baudRate,
				data_bits: dataBits,
				stop_bits: stopBits,
				parity,
			},
		});
	}

	async uartWrite(port: number, data: string[]): Promise<void> {
		await this.sendCommand({ type: "uart_write", payload: { port, data } });
	}

	uartRead(
		port: number,
		bytesToRead: number,
		timeoutMs?: number,
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "uart_read",
			payload: {
				port,
				bytes_to_read: bytesToRead,
				timeout_ms: timeoutMs,
			},
		});
	}

	async uartListen(
		port: number,
		options: UartListenOptions = {},
	): Promise<void> {
		const { idleMs } = options;
		const end = options.end ?? (idleMs === undefined ? "\n" : undefined);
		await this.sendCommandAndWait({
			type: "uart_listen",
			payload: {
				port,
				enable: true,
				end:
					typeof end === "string"
						? toHexBytes(new TextEncoder().encode(end))
						: end,
				idle_ms: idleMs,
			},
		});
	}

	async uartStopListening(port: number): Promise<void> {
		await this.sendCommandAndWait({
			type: "uart_listen",
			payload: { port, enable: false },
		});
	}

	async pioWs2812Configure(pin: number, numLeds: number): Promise<void> {
		await this.sendCommand({
			type: "pio_ws2812_configure",
			payload: { pin, num_leds: numLeds },
		});
	}

	async pioWs2812Update(pixels: [number, number, number][]): Promise<void> {
		await this.sendCommand({
			type: "pio_ws2812_update",
			payload: { pixels },
		});
	}

	onewireSearch(pin: number): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "onewire_search",
			payload: { pin },
		});
	}

	onewireReadTemperature(pin: number, rom?: string): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "onewire_read_temp",
			payload: rom === undefined ? { pin } : { pin, rom },
		});
	}

	async configureCounter(
		pin: number,
		{
			edge = "falling",
			pull = "up",
			debounceUs = 0,
			pinB,
		}: CounterOptions = {},
	): Promise<void> {
		// The board can refuse a pin: this must not fail silently.
		await this.sendCommandAndWait({
			type: "counter_configure",
			payload: {
				pin,
				...(pinB === undefined ? {} : { pin_b: pinB }),
				edge,
				pull,
				debounce_us: debounceUs,
			},
		});
	}

	async readCounter(
		pin: number,
		{ reset = false }: { reset?: boolean } = {},
	): Promise<CounterReading> {
		const response = await this.sendCommandAndWait({
			type: "counter_read",
			payload: { pin, reset },
		});
		if (response.type !== "counter_read_result") {
			throw new Error(`Unexpected response to counter_read: ${response.type}`);
		}
		const { count, elapsed_ms } = response.payload;
		return { count, elapsedMs: elapsed_ms };
	}

	dhtRead(pin: number, model: "dht11" | "dht22"): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "dht_read",
			payload: { pin, model },
		});
	}

	async persistLog(level: string, message: string): Promise<void> {
		this.host.persistLog(level, message);
	}

	async emitState(entityId: string, value: unknown): Promise<void> {
		this.host.emitState(entityId, value);
	}
}
