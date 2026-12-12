import type { DeviceCommand, DeviceCommandType } from "../commands.js";
import { DEVICE_COMMAND_TYPES } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import type { DeviceSenderInterface, KVInterface } from "../runtime.js";
import { validateDeviceCommandPayload } from "../validation.js";
import { MemoryKv } from "./kv.js";
import type {
	CommandResponseSource,
	CommandResponseSpec,
	RecordedCommand,
} from "./types.js";

/** The slice of the harness the fake device needs (avoids a runtime cycle). */
export interface HarnessCore {
	readonly name: string;
	readonly connected: boolean;
	readonly now: number;
	readonly commandTimeoutMs: number;
	readonly capabilities: ReadonlySet<string>;
	readonly commandResponses: Record<string, CommandResponseSource>;
	nextCommandId(): string;
	recordCommand(command: RecordedCommand): void;
	recordLog(level: string, message: string): void;
	recordState(entityId: string, value: unknown): void;
}

const DHT_DEFAULT_CELSIUS = 21.5;
const DHT_DEFAULT_HUMIDITY = 45;
const DEFAULT_ROM = "28FF641E8D3C4A41";

function ack(id: string, type: string): DeviceResponse {
	return { id, type: "command_ack", payload: { command_type: type } };
}

function zeros(count: number): string[] {
	return Array.from({ length: Math.max(0, count) }, () => "0x00");
}

/**
 * Realistic success response for each command type, derived from the shapes in
 * `responses.ts`. Values are benign defaults (LED off, ADC midpoint, one
 * DS18B20 present); scenario JSON overrides them per command type.
 */
export function defaultResponse(command: RecordedCommand): DeviceResponse {
	const { id, type } = command;
	const payload = (command.payload ?? {}) as Record<string, unknown>;

	switch (type) {
		case "get_pin_state": {
			const mode = payload.mode === "analog" ? "analog" : "digital";
			return {
				id,
				type: "pin_state_update",
				payload:
					mode === "analog"
						? { pin: Number(payload.pin), mode, value: 2048 }
						: { pin: Number(payload.pin), mode, value: "low" },
			} as DeviceResponse;
		}
		case "i2c_scan":
			return {
				id,
				type: "i2c_scan_result",
				payload: {
					bus: Number(payload.bus),
					addresses_found: [],
				},
			};
		case "i2c_read":
			return {
				id,
				type: "i2c_read_result",
				payload: {
					bus: Number(payload.bus),
					address: String(payload.address),
					data: zeros(Number(payload.bytes_to_read)),
				},
			};
		case "get_temperature":
			return {
				id,
				type: "temperature_result",
				payload: { celsius: 21.5 },
			};
		case "spi_transfer":
			return {
				id,
				type: "spi_transfer_result",
				payload: {
					bus: Number(payload.bus),
					data: zeros(Array.isArray(payload.data) ? payload.data.length : 0),
				},
			};
		case "spi_read":
			return {
				id,
				type: "spi_read_result",
				payload: {
					bus: Number(payload.bus),
					data: zeros(Number(payload.bytes_to_read)),
				},
			};
		case "uart_read": {
			const bytes = Number(payload.bytes_to_read);
			return {
				id,
				type: "uart_read_result",
				payload: {
					port: Number(payload.port),
					data: zeros(bytes),
					bytes_read: bytes,
				},
			};
		}
		case "onewire_search":
			return {
				id,
				type: "onewire_search_result",
				payload: {
					pin: Number(payload.pin),
					roms: [DEFAULT_ROM],
				},
			};
		case "onewire_read_temp":
			return {
				id,
				type: "onewire_temp_result",
				payload: {
					pin: Number(payload.pin),
					rom: typeof payload.rom === "string" ? payload.rom : "",
					celsius: 21.5,
				},
			};
		case "dht_read":
			return {
				id,
				type: "dht_read_result",
				payload: {
					pin: Number(payload.pin),
					celsius: DHT_DEFAULT_CELSIUS,
					humidity_pct: DHT_DEFAULT_HUMIDITY,
				},
			};
		default:
			return ack(id, type);
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function notConnectedError(type: string): Error {
	return new Error(
		`Device not connected - commands are not queued. Cannot send "${type}" while the harness is disconnected; call h.connect() first.`,
	);
}

function notSupportedError(
	type: string,
	capabilities: ReadonlySet<string>,
): Error {
	const available = [...capabilities].sort().join(", ") || "none";
	const error = new Error(
		`command_not_supported: the simulated firmware does not implement "${type}".`,
	) as Error & { code?: string; hint?: string; docs?: string };
	error.code = "command_not_supported";
	error.hint =
		"Add the command to the harness `capabilities` list (or fix the script) - supported: " +
		available;
	error.docs = "https://docs.devicesdk.com/concepts/device-api/";
	return error;
}

/**
 * In-memory stand-in for `this.env.DEVICE`. It records every command the
 * script sends, answers with realistic defaults or a programmable response,
 * enforces the connection gate and the firmware capability matrix, and writes
 * KV/log/state into the harness.
 */
export class FakeDevice implements DeviceSenderInterface {
	readonly kv: KVInterface;

	constructor(private readonly harness: HarnessCore) {
		this.kv = new MemoryKv();
	}

	private assertConnected(type: string): void {
		if (!this.harness.connected) throw notConnectedError(type);
	}

	private assertSupported(type: string): void {
		if (!this.harness.capabilities.has(type)) {
			throw notSupportedError(type, this.harness.capabilities);
		}
	}

	private record(command: Omit<DeviceCommand, "id">): RecordedCommand {
		const full = {
			...command,
			id: this.harness.nextCommandId(),
			at: this.harness.now,
		} as RecordedCommand;
		this.harness.recordCommand(full);
		return full;
	}

	async sendCommand(command: Omit<DeviceCommand, "id">): Promise<void> {
		this.assertConnected(command.type);
		this.assertSupported(command.type);
		validateDeviceCommandPayload(command);
		this.record(command);
	}

	async sendCommandAndWait<T extends DeviceCommand>(
		command: Omit<T, "id">,
	): Promise<DeviceResponse> {
		this.assertConnected(command.type);
		this.assertSupported(command.type);
		validateDeviceCommandPayload(command);
		const recorded = this.record(command);
		return this.respond(recorded);
	}

	private async respond(command: RecordedCommand): Promise<DeviceResponse> {
		const source = this.harness.commandResponses[command.type];
		const spec: CommandResponseSpec =
			typeof source === "function" ? source(command) : (source ?? {});

		if (spec.delayMs && spec.delayMs > 0) {
			await sleep(spec.delayMs);
		}

		if (spec.timeout) {
			const ms = this.harness.commandTimeoutMs;
			await sleep(ms);
			throw new Error(
				`Timeout: No response from device for command '${command.type}' with id '${command.id}' within ${Math.round(ms / 1000)} seconds.`,
			);
		}

		if (spec.error !== undefined) {
			throw new Error(`Device error: ${spec.error}`);
		}

		const base = defaultResponse(command);
		if (!spec.response) return base;
		return {
			...base,
			...spec.response,
			id: command.id,
		} as DeviceResponse;
	}

	async reboot(): Promise<void> {
		await this.sendCommand({ type: "reboot", payload: {} });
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

	async getPinState(
		pin: number,
		mode: "analog" | "digital",
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "get_pin_state",
			payload: { pin, mode },
		});
	}

	async i2cScan(bus: number): Promise<DeviceResponse> {
		return this.sendCommandAndWait({ type: "i2c_scan", payload: { bus } });
	}

	async i2cWrite(bus: number, address: string, data: string[]): Promise<void> {
		await this.sendCommand({
			type: "i2c_write",
			payload: { bus, address, data },
		});
	}

	async i2cRead(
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
		pull?: "up" | "down" | "none",
	): Promise<void> {
		await this.sendCommand({
			type: "configure_gpio_input_monitoring",
			payload: { pin, enable, pull },
		});
	}

	async getTemperature(): Promise<DeviceResponse> {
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

	async spiTransfer(bus: number, data: string[]): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "spi_transfer",
			payload: { bus, data },
		});
	}

	async spiWrite(bus: number, data: string[]): Promise<void> {
		await this.sendCommand({ type: "spi_write", payload: { bus, data } });
	}

	async spiRead(bus: number, bytesToRead: number): Promise<DeviceResponse> {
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

	async uartRead(
		port: number,
		bytesToRead: number,
		timeoutMs?: number,
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "uart_read",
			payload: { port, bytes_to_read: bytesToRead, timeout_ms: timeoutMs },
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

	async onewireSearch(pin: number): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "onewire_search",
			payload: { pin },
		});
	}

	async onewireReadTemperature(
		pin: number,
		rom?: string,
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "onewire_read_temp",
			payload: rom === undefined ? { pin } : { pin, rom },
		});
	}

	async dhtRead(
		pin: number,
		model: "dht11" | "dht22",
	): Promise<DeviceResponse> {
		return this.sendCommandAndWait({
			type: "dht_read",
			payload: { pin, model },
		});
	}

	async persistLog(level: string, message: string): Promise<void> {
		this.harness.recordLog(level, message);
	}

	async emitState(entityId: string, value: unknown): Promise<void> {
		this.harness.recordState(entityId, value);
	}
}

/** All command types this harness can simulate by default. */
export const ALL_HARNESS_COMMANDS: readonly DeviceCommandType[] =
	DEVICE_COMMAND_TYPES;
