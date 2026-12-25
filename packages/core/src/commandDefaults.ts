import type { DeviceResponse } from "./responses.js";

/** Shared default sensor and pin values for headless and UI simulation. */
export const DEFAULT_TEMPERATURE_CELSIUS = 21.5;
export const DEFAULT_DHT_HUMIDITY_PCT = 45;
export const DEFAULT_ONEWIRE_ROM = "28FF641E8D3C4A41";
/** 12-bit ADC midpoint used when no pin state has been set. */
export const DEFAULT_ANALOG_READ = 2048;

export interface DefaultResponseCommand {
	id: string;
	type: string;
	payload?: unknown;
}

function ack(id: string, type: string): DeviceResponse {
	return { id, type: "command_ack", payload: { command_type: type } };
}

function zeros(count: number): string[] {
	return Array.from({ length: Math.max(0, count) }, () => "0x00");
}

/**
 * Pure default command response shared by `@devicesdk/core/harness` and the
 * simulation UI. Benign defaults: LED low, ADC midpoint, 21.5 C / 45 % RH,
 * one DS18B20 at the canned ROM; stateful UI commands may override these.
 */
export function defaultCommandResponse(
	command: DefaultResponseCommand,
): DeviceResponse {
	const { id, type } = command;
	const payload = (
		command.payload && typeof command.payload === "object"
			? command.payload
			: {}
	) as Record<string, unknown>;

	switch (type) {
		case "get_pin_state": {
			const mode = payload.mode === "analog" ? "analog" : "digital";
			return {
				id,
				type: "pin_state_update",
				payload:
					mode === "analog"
						? {
								pin: Number(payload.pin),
								mode,
								value: DEFAULT_ANALOG_READ,
							}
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
				payload: { celsius: DEFAULT_TEMPERATURE_CELSIUS },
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
					roms: [DEFAULT_ONEWIRE_ROM],
				},
			};
		case "onewire_read_temp":
			return {
				id,
				type: "onewire_temp_result",
				payload: {
					pin: Number(payload.pin),
					rom: typeof payload.rom === "string" ? payload.rom : "",
					celsius: DEFAULT_TEMPERATURE_CELSIUS,
				},
			};
		case "dht_read":
			return {
				id,
				type: "dht_read_result",
				payload: {
					pin: Number(payload.pin),
					celsius: DEFAULT_TEMPERATURE_CELSIUS,
					humidity_pct: DEFAULT_DHT_HUMIDITY_PCT,
				},
			};
		case "counter_read":
			return {
				id,
				type: "counter_read_result",
				payload: { pin: Number(payload.pin), count: 0, elapsed_ms: 1000 },
			};
		case "set_pin_config":
		case "reboot":
		default:
			return ack(id, type);
	}
}
