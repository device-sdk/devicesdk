import {
	type CommandNotSupportedError,
	DEVICE_COMMAND_TYPES,
	DEVICE_PROTOCOL_VERSION,
	type DeviceCommandType,
	type FirmwareCapabilityMatrix,
	type FirmwareLimits,
	type HandshakeParseResult,
	type HandshakeRejectionCode,
	handshakeRejectionMessage,
	parseDeviceHandshake,
} from "@devicesdk/core";
import { z } from "zod";

/**
 * Firmware capability handshake (F1.3).
 *
 * Every firmware announces, in the first frame after the WebSocket opens:
 *
 *   { "type": "device_connected",
 *     "payload": { "protocol": 1, "firmware_version": "0.4.0",
 *                  "device_type": "esp32c61",
 *                  "capabilities": ["reboot", "set_gpio_state", ...],
 *                  "limits": { "max_frame_bytes": 4608,
 *                              "max_command_payload_bytes": 4096 } } }
 *
 * `limits` is informational for now: the server stores and exposes it but does
 * not size or split frames from it yet (follow-up note in the F4/F2 plan).
 *
 * The server persists this matrix, exposes it through the device status API
 * and gates command dispatch on it, so a command a firmware does not implement
 * fails immediately with `command_not_supported` instead of waiting out the
 * 5 second timeout. There is no legacy fallback: a connection without the
 * protocol field and capability list is rejected and must be reflashed.
 *
 * Handshake validation itself lives in `@devicesdk/core` (shared with the CLI
 * dev worker and simulator); this module re-exports it and keeps the server's
 * capability gating and persistence helpers.
 */
export {
	type FirmwareCapabilityMatrix,
	type HandshakeParseResult,
	type HandshakeRejectionCode,
	handshakeRejectionMessage,
	parseDeviceHandshake,
};

/** Command names known to this server build (shared with REST/MCP validation). */
export const KNOWN_COMMAND_TYPES: readonly string[] = DEVICE_COMMAND_TYPES;

// Persisted `devices.limits` columns are still rebuilt from SQLite JSON with
// the historical zod shape; handshake payloads use the shared core parser.
const StoredLimitsSchema = z
	.object({
		max_frame_bytes: z
			.number()
			.int()
			.positive()
			.max(1024 * 1024),
		max_command_payload_bytes: z
			.number()
			.int()
			.positive()
			.max(1024 * 1024),
	})
	.passthrough();

/** Not a command of scripts: the board updates over the network. */
const OTA_CAPABILITY = "ota";

/** Capability names the firmware announced that this server build does not know. */
export function unknownCapabilities(
	matrix: FirmwareCapabilityMatrix | null,
): string[] {
	if (!matrix) return [];
	return matrix.capabilities.filter(
		(name) => name !== OTA_CAPABILITY && !KNOWN_COMMAND_TYPES.includes(name),
	);
}

/** Whether the matrix announces support for a command type. */
export function matrixSupportsCommand(
	matrix: FirmwareCapabilityMatrix | null,
	commandType: string,
): boolean {
	if (!matrix) return false;
	return matrix.capabilities.includes(commandType);
}

/** Actionable error for a command the firmware did not announce. */
export function commandNotSupportedError(
	matrix: FirmwareCapabilityMatrix | null,
	commandType: string,
): CommandNotSupportedError {
	const firmware = matrix
		? `${matrix.deviceType} firmware ${matrix.firmwareVersion}`
		: "this device (capabilities not announced yet)";
	return {
		code: "command_not_supported",
		message: `Command '${commandType}' is not supported by ${firmware}.`,
		hint: matrix
			? `Reflash the device with a firmware release that implements '${commandType}' (devicesdk flash <device>) or use a target that supports it. The firmware announced: ${matrix.capabilities.join(", ")}.`
			: "Reconnect the device so it announces its capabilities, then retry.",
		docs: "https://docs.devicesdk.com/concepts/device-api/#command-capabilities",
	};
}

/** Columns persisted on the devices row (migration 0035). */
export function matrixToDeviceColumns(matrix: FirmwareCapabilityMatrix): {
	protocol: number;
	capabilities: string;
	limits: string;
} {
	return {
		protocol: matrix.protocol,
		capabilities: JSON.stringify(matrix.capabilities),
		limits: JSON.stringify(matrix.limits),
	};
}

/** Rebuilds the matrix from a persisted devices row, or null if never seen. */
export function matrixFromDeviceRow(
	row: {
		protocol?: number | null;
		capabilities?: string | null;
		limits?: string | null;
		firmware_version?: string | null;
		device_type?: string | null;
	} | null,
): FirmwareCapabilityMatrix | null {
	if (!row || row.protocol === null || row.protocol === undefined) return null;
	if (!row.capabilities || !row.limits) return null;
	if (
		typeof row.protocol !== "number" ||
		!Number.isSafeInteger(row.protocol) ||
		row.protocol <= 0
	) {
		return null;
	}
	try {
		const capabilities = JSON.parse(row.capabilities) as unknown;
		const limits = JSON.parse(row.limits) as unknown;
		// Validate the stored shape with the shared parser. The protocol column
		// is checked above (it may outlive a protocol bump while persisted);
		// normalize it only for the shape check, then surface the row's value.
		const parsed = parseDeviceHandshake({
			protocol: DEVICE_PROTOCOL_VERSION,
			firmware_version: row.firmware_version,
			device_type: row.device_type,
			capabilities,
			limits,
		});
		if (!parsed.ok) return null;
		return {
			protocol: row.protocol,
			firmwareVersion: parsed.matrix.firmwareVersion,
			deviceType: parsed.matrix.deviceType,
			capabilities: [...(capabilities as string[])],
			limits: parsed.matrix.limits,
		};
	} catch {
		return null;
	}
}

/** True when `name` is a command this platform build knows about. */
export function isKnownCommandType(name: string): name is DeviceCommandType {
	return KNOWN_COMMAND_TYPES.includes(name);
}

/** Parses the persisted `devices.capabilities` JSON column, tolerating junk. */
export function parsePersistedCapabilities(
	value: string | null | undefined,
): string[] {
	if (!value) return [];
	try {
		const parsed = JSON.parse(value) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((entry): entry is string => typeof entry === "string");
	} catch {
		return [];
	}
}

/** Parses the persisted `devices.limits` JSON column, tolerating junk. */
export function parsePersistedLimits(
	value: string | null | undefined,
): FirmwareLimits | null {
	if (!value) return null;
	try {
		const parsed = JSON.parse(value) as unknown;
		const result = StoredLimitsSchema.safeParse(parsed);
		return result.success ? (result.data as FirmwareLimits) : null;
	} catch {
		return null;
	}
}
