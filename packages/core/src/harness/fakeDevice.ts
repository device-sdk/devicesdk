import type { DeviceCommandType } from "../commands.js";
import { DEVICE_COMMAND_TYPES } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import type { RecordedCommand } from "./types.js";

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

/** All command types this harness can simulate by default. */
export const ALL_HARNESS_COMMANDS: readonly DeviceCommandType[] =
	DEVICE_COMMAND_TYPES;
