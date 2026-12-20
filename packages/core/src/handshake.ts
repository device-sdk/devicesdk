import { DEVICE_TYPES, type DeviceType } from "./identity.js";
import {
	DEVICE_PROTOCOL_VERSION,
	type FirmwareLimits,
	type FirmwareTelemetry,
	parseFirmwareBuildSeq,
} from "./responses.js";

/**
 * Device `device_connected` handshake validation shared by runtime adapters.
 * Mirrors the server's mandatory handshake contract without depending on the
 * server package (or a validation framework): protocol, firmware_version,
 * device_type, capabilities and limits are required; optional fields are
 * advisory and sanitised in isolation.
 */
export const WS_CLOSE_FIRMWARE_TOO_OLD = 4400;

const SEMVER = /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/;
const FINGERPRINT_ID = /^[0-9a-f]{16}$/;
const MAX_HANDSHAKE_BYTES = 1024 * 1024;

export interface FirmwareCapabilityMatrix {
	protocol: number;
	firmwareVersion: string;
	deviceType: DeviceType;
	/** Command type names the firmware announced. Unknown names are kept. */
	capabilities: string[];
	limits: FirmwareLimits;
	telemetry?: FirmwareTelemetry;
	flashSize?: number;
	buildSeq?: number;
	trustSeq?: number;
	otaKeyIds?: string[];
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeUint32(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
	return value >= 0 && value <= 0xffffffff ? value : undefined;
}

function sanitizeFingerprintIds(
	value: unknown,
	max: number,
): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const ids: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const id = entry.toLowerCase();
		if (!FINGERPRINT_ID.test(id) || ids.includes(id)) continue;
		ids.push(id);
		if (ids.length >= max) break;
	}
	return ids.length > 0 ? ids : undefined;
}

function sanitizeTelemetry(value: unknown): FirmwareTelemetry | undefined {
	if (!isRecord(value)) return undefined;
	const out: FirmwareTelemetry = {};
	if (value.uptime_ms !== undefined) {
		if (
			typeof value.uptime_ms !== "number" ||
			!Number.isInteger(value.uptime_ms) ||
			value.uptime_ms < 0
		) {
			return undefined;
		}
		out.uptime_ms = value.uptime_ms;
	}
	if (value.free_heap_bytes !== undefined) {
		if (
			typeof value.free_heap_bytes !== "number" ||
			!Number.isInteger(value.free_heap_bytes) ||
			value.free_heap_bytes < 0
		) {
			return undefined;
		}
		out.free_heap_bytes = value.free_heap_bytes;
	}
	if (value.largest_free_block_bytes !== undefined) {
		if (
			typeof value.largest_free_block_bytes !== "number" ||
			!Number.isInteger(value.largest_free_block_bytes) ||
			value.largest_free_block_bytes < 0
		) {
			return undefined;
		}
		out.largest_free_block_bytes = value.largest_free_block_bytes;
	}
	if (value.rssi_dbm !== undefined) {
		if (
			typeof value.rssi_dbm !== "number" ||
			!Number.isInteger(value.rssi_dbm)
		) {
			return undefined;
		}
		out.rssi_dbm = value.rssi_dbm;
	}
	if (value.reset_reason !== undefined) {
		if (
			typeof value.reset_reason !== "string" ||
			value.reset_reason.length > 64
		) {
			return undefined;
		}
		const cleaned = value.reset_reason
			.toLowerCase()
			.replace(/[^a-z0-9_-]/g, "")
			.slice(0, 32);
		if (cleaned.length > 0) out.reset_reason = cleaned;
	}
	return out;
}

function validateRequired(record: Record<string, unknown>): {
	issues: string[];
	limits?: FirmwareLimits;
} {
	const issues: string[] = [];
	if (
		typeof record.protocol !== "number" ||
		!Number.isInteger(record.protocol) ||
		record.protocol <= 0
	) {
		issues.push("protocol: expected a positive integer");
	}
	if (typeof record.firmware_version !== "string") {
		issues.push("firmware_version: expected a string");
	} else if (
		record.firmware_version.length > 32 ||
		!SEMVER.test(record.firmware_version)
	) {
		issues.push(
			"firmware_version: must match MAJOR.MINOR.PATCH with optional suffix (max 32 chars)",
		);
	}
	if (
		typeof record.device_type !== "string" ||
		!(DEVICE_TYPES as readonly string[]).includes(record.device_type)
	) {
		issues.push(`device_type: expected one of ${DEVICE_TYPES.join(", ")}`);
	}
	const capabilities = record.capabilities as unknown[];
	if (capabilities.length < 1 || capabilities.length > 128) {
		issues.push("capabilities: expected 1 to 128 command names");
	}
	for (let i = 0; i < capabilities.length; i++) {
		const entry = capabilities[i];
		if (typeof entry !== "string" || entry.length < 1 || entry.length > 64) {
			issues.push(`capabilities.${i}: expected a string of 1..64 chars`);
		}
	}
	const rawLimits = record.limits;
	if (!isRecord(rawLimits)) {
		issues.push("limits: expected an object");
		return { issues };
	}
	for (const key of ["max_frame_bytes", "max_command_payload_bytes"] as const) {
		const value = rawLimits[key];
		if (
			typeof value !== "number" ||
			!Number.isInteger(value) ||
			value <= 0 ||
			value > MAX_HANDSHAKE_BYTES
		) {
			issues.push(
				`limits.${key}: expected a positive integer up to ${MAX_HANDSHAKE_BYTES}`,
			);
		}
	}
	if (issues.length > 0) return { issues };
	return {
		issues,
		limits: {
			max_frame_bytes: rawLimits.max_frame_bytes as number,
			max_command_payload_bytes: rawLimits.max_command_payload_bytes as number,
		},
	};
}

/**
 * Validates a `device_connected` payload. Missing protocol or capabilities is
 * reported as `firmware_too_old` (legacy firmware) so callers can surface a
 * reflash hint; shape errors are `invalid_handshake`; a different protocol
 * version is `protocol_mismatch`.
 */
export function parseDeviceHandshake(payload: unknown): HandshakeParseResult {
	const record = isRecord(payload) ? payload : {};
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

	const { issues, limits } = validateRequired(record);
	if (issues.length > 0 || !limits) {
		return {
			ok: false,
			code: "invalid_handshake",
			message: handshakeRejectionMessage(
				"invalid_handshake",
				issues.join("; ") || "payload is invalid",
			),
		};
	}

	const protocol = record.protocol as number;
	if (protocol !== DEVICE_PROTOCOL_VERSION) {
		return {
			ok: false,
			code: "protocol_mismatch",
			message: handshakeRejectionMessage(
				"protocol_mismatch",
				`Device speaks protocol ${protocol}, this server speaks ${DEVICE_PROTOCOL_VERSION}.`,
			),
		};
	}

	const firmwareVersion = record.firmware_version as string;
	const buildSeq = parseFirmwareBuildSeq(firmwareVersion);
	const flashSize =
		typeof record.flash_size === "number" &&
		Number.isInteger(record.flash_size) &&
		record.flash_size > 0 &&
		record.flash_size <= 64 * 1024 * 1024
			? record.flash_size
			: undefined;
	const trustSeq = sanitizeUint32(record.trust_seq);
	const otaKeyIds = sanitizeFingerprintIds(record.ota_key_ids, 2);
	const caIds = sanitizeFingerprintIds(record.ca_ids, 3);
	const telemetry = sanitizeTelemetry(record.telemetry);

	return {
		ok: true,
		matrix: {
			protocol,
			firmwareVersion,
			deviceType: record.device_type as DeviceType,
			capabilities: [
				...new Set(
					(record.capabilities as unknown[]).filter(
						(c): c is string => typeof c === "string",
					),
				),
			],
			limits,
			...(telemetry !== undefined ? { telemetry } : {}),
			...(flashSize !== undefined ? { flashSize } : {}),
			...(buildSeq !== undefined ? { buildSeq } : {}),
			...(trustSeq !== undefined ? { trustSeq } : {}),
			...(otaKeyIds ? { otaKeyIds } : {}),
			...(caIds ? { caIds } : {}),
		},
	};
}
