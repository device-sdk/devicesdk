// --- Device Responses ---
import { DEVICE_COMMAND_TYPES, type DeviceCommandType } from "./commands.js";
import type { DeviceType } from "./identity.js";

interface BaseResponse {
	id: string; // Should match the ID of the command it's responding to.
}

/**
 * Wire protocol version negotiated through the `device_connected` handshake.
 * Bumped whenever a device<->server frame changes shape incompatibly; the
 * server rejects connections that do not announce the version it speaks.
 */
export const DEVICE_PROTOCOL_VERSION = 1;

/** Firmware-reported limits the server uses to size and validate frames. */
export interface FirmwareLimits {
	/** Largest WebSocket frame the firmware will process, in bytes. */
	max_frame_bytes: number;
	/** Largest command payload the firmware accepts, in bytes. */
	max_command_payload_bytes: number;
}

/**
 * Canonical firmware build version: `MAJOR.MINOR.PATCH+SSSSSSSSSS` with exactly
 * ten decimal digits for the monotonic build sequence (plans/017 D3). The
 * suffix is NOT a date and NOT the IDF otadata counter.
 */
export const FIRMWARE_BUILD_VERSION_REGEX =
	/^(?<major>\d{1,10})\.(?<minor>\d{1,10})\.(?<patch>\d{1,10})\+(?<seq>\d{10})$/;

/**
 * Extracts `build_seq` from a firmware version string, or undefined when the
 * version predates the suffix. The version string is the authoritative source;
 * the handshake's explicit `build_seq` is only advisory.
 */
export function parseFirmwareBuildSeq(
	version: string | null | undefined,
): number | undefined {
	if (typeof version !== "string") return undefined;
	const match = FIRMWARE_BUILD_VERSION_REGEX.exec(version);
	if (!match?.groups?.seq) return undefined;
	const seq = Number(match.groups.seq);
	return Number.isSafeInteger(seq) && seq <= 0xffffffff ? seq : undefined;
}

/**
 * Optional boot diagnostics a firmware may include with the handshake. All
 * fields are advisory: servers that do not understand them ignore the object,
 * and fields may be absent on older firmware.
 */
export interface FirmwareTelemetry {
	/** Milliseconds since boot. */
	uptime_ms?: number;
	/** Free heap reported by the firmware, in bytes. */
	free_heap_bytes?: number;
	/** Largest contiguous free heap block, in bytes. */
	largest_free_block_bytes?: number;
	/** Wi-Fi RSSI in dBm (negative). */
	rssi_dbm?: number;
	/** Why the device last booted, e.g. "power_on" or "watchdog". */
	reset_reason?: string;
	/** The board set its fail-safe outputs while it was offline. */
	failsafe_applied?: boolean;
	/** How many local rules the board has saved. */
	local_rules?: number;
	/** How many offline readings the board has saved. */
	offline_readings?: number;
}

/**
 * First frame a device sends after the WebSocket opens. It is no longer
 * optional: the server closes connections that do not announce the protocol
 * version and a capability list (firmware older than 0.4 must be reflashed).
 */
export interface DeviceConnected extends BaseResponse {
	type: "device_connected";
	payload: {
		protocol: number;
		firmware_version: string;
		device_type: DeviceType;
		/** Command type names this firmware actually implements. */
		capabilities: DeviceCommandType[];
		limits: FirmwareLimits;
		/** Monotonic build sequence from the image version (plans/017 D3). */
		build_seq?: number;
		/** Flash size in bytes when the firmware announces it. */
		flash_size?: number;
		/** Trust-store sequence and fingerprint ids (advisory, untrusted). */
		trust_seq?: number;
		ota_key_ids?: string[];
		ca_ids?: string[];
		/** Optional boot diagnostics; unknown fields are ignored by readers. */
		telemetry?: FirmwareTelemetry;
	};
}

/**
 * Builds the mandatory capabilities handshake a device (or a simulator acting
 * as one) sends as its first frame. Centralised so every emitter announces the
 * same shape; a frame without `payload` is rejected by the server.
 */
export function buildDeviceConnectedFrame(input: {
	firmwareVersion: string;
	deviceType: DeviceType;
	/** Commands the emitter really implements. Defaults to all known commands. */
	capabilities?: readonly DeviceCommandType[];
	limits?: FirmwareLimits;
	telemetry?: FirmwareTelemetry;
	buildSeq?: number;
	flashSize?: number;
	trustSeq?: number;
	otaKeyIds?: string[];
	caIds?: string[];
	protocol?: number;
	id?: string;
}): DeviceConnected {
	return {
		id: input.id ?? "",
		type: "device_connected",
		payload: {
			protocol: input.protocol ?? DEVICE_PROTOCOL_VERSION,
			firmware_version: input.firmwareVersion,
			device_type: input.deviceType,
			capabilities: [...(input.capabilities ?? DEVICE_COMMAND_TYPES)],
			limits: input.limits ?? {
				max_frame_bytes: 4608,
				max_command_payload_bytes: 4096,
			},
			...(input.buildSeq !== undefined ? { build_seq: input.buildSeq } : {}),
			...(input.flashSize !== undefined ? { flash_size: input.flashSize } : {}),
			...(input.trustSeq !== undefined ? { trust_seq: input.trustSeq } : {}),
			...(input.otaKeyIds ? { ota_key_ids: input.otaKeyIds } : {}),
			...(input.caIds ? { ca_ids: input.caIds } : {}),
			...(input.telemetry ? { telemetry: input.telemetry } : {}),
		},
	};
}

/**
 * Error returned when a command is valid platform-wide but the connected
 * firmware does not implement it (for example `set_pin_config`, or
 * `pio_ws2812_*` on an ESP32 target). Raised before the command is sent, so
 * it never waits out the 5 second command timeout.
 */
export interface CommandNotSupportedError {
	code: "command_not_supported";
	message: string;
	hint?: string;
	docs?: string;
}

// Discriminated by `payload.mode` so the value type is precise per mode:
// digital reads return "high" | "low" (matching the firmware's natural shape),
// analog reads return a numeric ADC value.
export type PinStateUpdate =
	| (BaseResponse & {
			type: "pin_state_update";
			payload: {
				pin: number;
				mode: "digital";
				value: "high" | "low";
			};
	  })
	| (BaseResponse & {
			type: "pin_state_update";
			payload: {
				pin: number;
				mode: "analog";
				value: number;
			};
	  });

export interface I2cScanResult extends BaseResponse {
	type: "i2c_scan_result";
	payload: {
		bus: number;
		addresses_found: string[];
	};
}

export interface I2cReadResult extends BaseResponse {
	type: "i2c_read_result";
	payload: {
		bus: number;
		address: string;
		data: string[];
	};
}

export interface CommandAck extends BaseResponse {
	type: "command_ack";
	payload: {
		command_type: string;
	};
}

export interface CommandError extends BaseResponse {
	type: "command_error";
	payload: {
		command_type: string;
		error: string;
	};
}

export interface GpioStateChanged extends BaseResponse {
	type: "gpio_state_changed";
	payload: {
		pin: number;
		state: "high" | "low";
	};
}

/** Comes from a pin prepared with `configureButton`. */
export interface ButtonEvent extends BaseResponse {
	type: "button_event";
	payload: {
		pin: number;
		event: "click" | "double_click" | "long_press";
	};
}

/** A local rule set an output. See `setLocalRules`. */
export interface LocalRuleEvent extends BaseResponse {
	type: "local_rule";
	payload: {
		/** Position in the list of rules, from 0. */
		rule: number;
		/** The output, and its new state. */
		pin: number;
		state: "high" | "low";
	};
}

export interface TemperatureResult extends BaseResponse {
	type: "temperature_result";
	payload: {
		celsius: number;
	};
}

export interface SpiTransferResult extends BaseResponse {
	type: "spi_transfer_result";
	payload: {
		bus: number;
		data: string[];
	};
}

export interface SpiReadResult extends BaseResponse {
	type: "spi_read_result";
	payload: {
		bus: number;
		data: string[];
	};
}

export interface UartReadResult extends BaseResponse {
	type: "uart_read_result";
	payload: {
		port: number;
		data: string[];
		bytes_read: number;
	};
}

/** Comes from a port that listens, see `uartListen`. */
export interface UartData extends BaseResponse {
	type: "uart_data";
	payload: {
		port: number;
		/** At most 256 bytes, without the end marker. */
		data: string[];
		/** The same as UTF-8 text, without a `\r` at the end. */
		text: string;
	};
}

export interface OnewireSearchResult extends BaseResponse {
	type: "onewire_search_result";
	payload: {
		pin: number;
		/** 16-hex-character ROM codes, uppercase, no `0x` prefix. Empty when the
		 * bus responds but no DS18B20 is present; a bus that does not respond
		 * at all surfaces as a `command_error` instead. */
		roms: string[];
	};
}

export interface OnewireTempResult extends BaseResponse {
	type: "onewire_temp_result";
	payload: {
		pin: number;
		/** Empty string when the read used Skip ROM. */
		rom: string;
		celsius: number;
	};
}

export interface DhtReadResult extends BaseResponse {
	type: "dht_read_result";
	payload: {
		pin: number;
		celsius: number;
		humidity_pct: number;
	};
}

export interface CounterReadResult extends BaseResponse {
	type: "counter_read_result";
	payload: {
		pin: number;
		/** Pulses, or encoder steps: these are negative in one direction. */
		count: number;
		/** Time since the count was zero. */
		elapsed_ms: number;
	};
}

export type DeviceResponse =
	| DeviceConnected
	| PinStateUpdate
	| I2cScanResult
	| I2cReadResult
	| CommandAck
	| CommandError
	| GpioStateChanged
	| ButtonEvent
	| LocalRuleEvent
	| TemperatureResult
	| SpiTransferResult
	| SpiReadResult
	| UartReadResult
	| UartData
	| OnewireSearchResult
	| OnewireTempResult
	| DhtReadResult
	| CounterReadResult;

// --- Command to Response Mapping ---
export type CommandResponseTypeMap = {
	reboot: CommandAck;
	set_gpio_state: CommandAck;
	set_pwm_state: CommandAck;
	set_pin_config: CommandAck;
	get_pin_state: PinStateUpdate;
	i2c_configure: CommandAck;
	i2c_scan: I2cScanResult;
	i2c_write: CommandAck;
	i2c_read: I2cReadResult;
	i2c_batch_write: CommandAck;
	display_update: CommandAck;
	configure_gpio_input_monitoring: CommandAck;
	configure_button: CommandAck;
	get_temperature: TemperatureResult;
	watchdog_configure: CommandAck;
	watchdog_feed: CommandAck;
	spi_configure: CommandAck;
	spi_transfer: SpiTransferResult;
	spi_write: CommandAck;
	spi_read: SpiReadResult;
	uart_configure: CommandAck;
	uart_write: CommandAck;
	uart_read: UartReadResult;
	uart_listen: CommandAck;
	pio_ws2812_configure: CommandAck;
	pio_ws2812_update: CommandAck;
	onewire_search: OnewireSearchResult;
	onewire_read_temp: OnewireTempResult;
	dht_read: DhtReadResult;
	configure_failsafe: CommandAck;
	configure_local_rules: CommandAck;
	configure_offline_readings: CommandAck;
	counter_configure: CommandAck;
	counter_read: CounterReadResult;
	deep_sleep: CommandAck;
};
