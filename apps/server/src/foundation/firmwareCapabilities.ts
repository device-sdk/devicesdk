import {
	type CommandNotSupportedError,
	DEVICE_COMMAND_TYPES,
	DEVICE_PROTOCOL_VERSION,
	DEVICE_TYPES,
	type DeviceCommandType,
	type DeviceType,
	type FirmwareLimits,
	type FirmwareTelemetry,
	parseFirmwareBuildSeq,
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
 */

/** Command names known to this server build (shared with REST/MCP validation). */
export const KNOWN_COMMAND_TYPES: readonly string[] = DEVICE_COMMAND_TYPES;

const semver = /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/;

const fingerprintId = /^[0-9a-f]{16}$/;

function sanitizeUint32(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
	return value >= 0 && value <= 0xffffffff ? value : undefined;
}

/**
 * Fingerprint ids are device-supplied and advisory. Filter to the documented
 * 16-hex-char shape, deduplicate, and cap the slot count instead of rejecting
 * the handshake (a bad id must not knock a working device offline).
 */
function sanitizeFingerprintIds(
	value: unknown,
	max: number,
): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const ids: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const id = entry.toLowerCase();
		if (!fingerprintId.test(id) || ids.includes(id)) continue;
		ids.push(id);
		if (ids.length >= max) break;
	}
	return ids.length > 0 ? ids : undefined;
}

const HandshakeLimitsSchema = z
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

/**
 * Optional boot diagnostics. Every field is optional and unknown keys pass
 * through so a newer firmware can add telemetry without an older server
 * rejecting the connection.
 */
const HandshakeTelemetrySchema = z
	.object({
		uptime_ms: z.number().int().nonnegative().optional(),
		free_heap_bytes: z.number().int().nonnegative().optional(),
		largest_free_block_bytes: z.number().int().nonnegative().optional(),
		rssi_dbm: z.number().int().optional(),
		// Device-controlled text that is echoed in diagnostics: keep it short
		// and to the vocabulary alphabet so a hostile firmware cannot inject
		// formatting/HTML through it. Empty after cleaning -> field dropped.
		reset_reason: z
			.string()
			.max(64)
			.optional()
			.transform((value) => {
				if (value === undefined) return undefined;
				const cleaned = value
					.toLowerCase()
					.replace(/[^a-z0-9_-]/g, "")
					.slice(0, 32);
				return cleaned.length > 0 ? cleaned : undefined;
			}),
	})
	.passthrough();

const HandshakePayloadSchema = z
	.object({
		protocol: z.number().int().positive(),
		firmware_version: z.string().max(32).regex(semver),
		device_type: z.enum(DEVICE_TYPES),
		// Firmware may be newer than this server build: allow unknown names and
		// a generous cap rather than rejecting a connection the server cannot
		// fully understand. Unknown names are kept (logged once per handshake)
		// and simply never match a command this server knows.
		capabilities: z.array(z.string().min(1).max(64)).min(1).max(128),
		// Physical flash size in bytes (plans/017). Advisory only, parsed in
		// isolation like telemetry: a bogus value must not knock an otherwise
		// valid device offline.
		flash_size: z
			.unknown()
			.optional()
			.transform((value) => {
				if (typeof value !== "number" || !Number.isInteger(value)) {
					return undefined;
				}
				return value > 0 && value <= 64 * 1024 * 1024 ? value : undefined;
			}),
		// Trust-store state (plans/017 D3c). Advisory only: parse each field in
		// isolation and drop a malformed value without rejecting the handshake.
		trust_seq: z.unknown().optional().transform(sanitizeUint32),
		ota_key_ids: z
			.unknown()
			.optional()
			.transform((value) => sanitizeFingerprintIds(value, 2)),
		ca_ids: z
			.unknown()
			.optional()
			.transform((value) => sanitizeFingerprintIds(value, 3)),
		limits: HandshakeLimitsSchema,
		// Telemetry is advisory: a malformed object must not reject an
		// otherwise valid handshake (a bad RSSI should not knock a device
		// offline). Parse it in isolation and drop it on failure.
		telemetry: z
			.unknown()
			.optional()
			.transform((value) => {
				if (value === undefined) return undefined;
				const parsed = HandshakeTelemetrySchema.safeParse(value);
				return parsed.success ? parsed.data : undefined;
			}),
	})
	.passthrough();

export interface FirmwareCapabilityMatrix {
	protocol: number;
	firmwareVersion: string;
	deviceType: DeviceType;
	/** Command type names the firmware announced. Unknown names are kept. */
	capabilities: string[];
	limits: FirmwareLimits;
	/** Optional boot diagnostics reported with the handshake. */
	telemetry?: FirmwareTelemetry;
	/** Flash size in bytes when the firmware announces it (plans/017). */
	flashSize?: number;
	/** Monotonic build sequence parsed from the version suffix. */
	buildSeq?: number;
	/** Trust-store sequence reported by the firmware (advisory). */
	trustSeq?: number;
	/** OTA key fingerprint ids (first 8 bytes of SHA-256(SPKI DER), hex). */
	otaKeyIds?: string[];
	/** Pinned-CA fingerprint ids, same encoding. */
	caIds?: string[];
}

export type HandshakeRejectionCode =
	| "firmware_too_old"
	| "protocol_mismatch"
	| "invalid_handshake";

export type HandshakeParseResult =
	| { ok: true; matrix: FirmwareCapabilityMatrix }
	| { ok: false; code: HandshakeRejectionCode; message: string };

/** Message persisted to the device log and written to the server log. */
export function handshakeRejectionMessage(
	code: HandshakeRejectionCode,
	detail: string,
): string {
	switch (code) {
		case "firmware_too_old":
			return `firmware too old: reflash this device with the current firmware release (handshake did not announce protocol/capabilities). ${detail}`;
		case "protocol_mismatch":
			return `firmware too old: reflash this device with the current firmware release (protocol mismatch). ${detail}`;
		default:
			return `invalid firmware handshake: reflash this device with the current firmware release. ${detail}`;
	}
}

/**
 * Validates a `device_connected` payload. Missing protocol or capabilities is
 * reported as `firmware_too_old` (legacy firmware) so the caller can log a
 * reflash hint; shape errors are `invalid_handshake`; a different protocol
 * version is `protocol_mismatch`.
 */
export function parseDeviceHandshake(payload: unknown): HandshakeParseResult {
	const record =
		payload && typeof payload === "object" && !Array.isArray(payload)
			? (payload as Record<string, unknown>)
			: {};

	if (
		typeof record.protocol !== "number" ||
		!Array.isArray(record.capabilities)
	) {
		const missing = [
			typeof record.protocol !== "number" ? "protocol" : null,
			Array.isArray(record.capabilities) ? null : "capabilities",
		]
			.filter(Boolean)
			.join(" + ");
		return {
			ok: false,
			code: "firmware_too_old",
			message: handshakeRejectionMessage(
				"firmware_too_old",
				`Missing: ${missing}.`,
			),
		};
	}

	const parsed = HandshakePayloadSchema.safeParse(record);
	if (!parsed.success) {
		return {
			ok: false,
			code: "invalid_handshake",
			message: handshakeRejectionMessage(
				"invalid_handshake",
				parsed.error.issues
					.map(
						(issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`,
					)
					.join("; "),
			),
		};
	}

	if (parsed.data.protocol !== DEVICE_PROTOCOL_VERSION) {
		return {
			ok: false,
			code: "protocol_mismatch",
			message: handshakeRejectionMessage(
				"protocol_mismatch",
				`Device speaks protocol ${parsed.data.protocol}, this server speaks ${DEVICE_PROTOCOL_VERSION}.`,
			),
		};
	}

	const buildSeq = parseFirmwareBuildSeq(parsed.data.firmware_version);

	return {
		ok: true,
		matrix: {
			protocol: parsed.data.protocol,
			firmwareVersion: parsed.data.firmware_version,
			deviceType: parsed.data.device_type,
			capabilities: [...new Set(parsed.data.capabilities)],
			limits: parsed.data.limits as FirmwareLimits,
			...(parsed.data.flash_size !== undefined
				? { flashSize: parsed.data.flash_size }
				: {}),
			...(buildSeq !== undefined ? { buildSeq } : {}),
			...(parsed.data.trust_seq !== undefined
				? { trustSeq: parsed.data.trust_seq }
				: {}),
			...(parsed.data.ota_key_ids
				? { otaKeyIds: parsed.data.ota_key_ids }
				: {}),
			...(parsed.data.ca_ids ? { caIds: parsed.data.ca_ids } : {}),
			...(parsed.data.telemetry
				? { telemetry: parsed.data.telemetry as FirmwareTelemetry }
				: {}),
		},
	};
}

/** Capability names the firmware announced that this server build does not know. */
export function unknownCapabilities(
	matrix: FirmwareCapabilityMatrix | null,
): string[] {
	if (!matrix) return [];
	return matrix.capabilities.filter(
		(name) => !KNOWN_COMMAND_TYPES.includes(name),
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
	try {
		const capabilities = JSON.parse(row.capabilities) as unknown;
		const limits = JSON.parse(row.limits) as unknown;
		const parsed = HandshakePayloadSchema.safeParse({
			protocol: row.protocol,
			firmware_version: row.firmware_version,
			device_type: row.device_type,
			capabilities,
			limits,
		});
		if (!parsed.success) return null;
		return {
			protocol: parsed.data.protocol,
			firmwareVersion: parsed.data.firmware_version,
			deviceType: parsed.data.device_type,
			capabilities: parsed.data.capabilities,
			limits: parsed.data.limits as FirmwareLimits,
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
		const result = HandshakeLimitsSchema.safeParse(parsed);
		return result.success ? (result.data as FirmwareLimits) : null;
	} catch {
		return null;
	}
}
