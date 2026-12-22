import { DEVICE_TYPES, type DeviceType } from "./identity.js";
import {
	DEVICE_PROTOCOL_VERSION,
	type FirmwareLimits,
	type FirmwareTelemetry,
	parseFirmwareBuildSeq,
} from "./responses.js";

/**
 * Device `device_connected` handshake validation shared by runtime adapters.
 * This is the single source of truth for the server, CLI dev worker and
 * simulator: protocol, firmware_version, device_type, capabilities and limits
 * are required; optional fields are advisory and sanitised in isolation.
 *
 * Rejection messages are part of the wire/server-log contract: they are
 * persisted to the device log and sent as the WebSocket close reason, so the
 * detail strings keep the exact `path: message` wording emitted by the
 * server's former zod validator.
 */
export const WS_CLOSE_FIRMWARE_TOO_OLD = 4400;

/**
 * Largest WebSocket frame payload accepted by the server and `devicesdk dev`.
 * Normal device-to-server frames stay below 2 KiB (256-byte hex read results,
 * 1.5 KiB handshake buffer); the worst known case (the Pico echoes an
 * untruncated command id in a command_error) is still far below 64 KiB. The
 * simulator can answer a 4096-byte read with ~28.8 KiB of `"0x00"` hex entries.
 * 64 KiB leaves clear headroom for both while replacing Bun's 16 MiB and
 * `ws`'s 100 MiB defaults.
 */
export const WS_MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * Serialized UTF-8 byte budgets for the optional handshake objects. Known
 * fields are always retained; unknown extras from newer firmware are dropped
 * once they no longer fit, without rejecting an otherwise valid device.
 */
export const MAX_HANDSHAKE_LIMITS_BYTES = 1024;
export const MAX_HANDSHAKE_TELEMETRY_BYTES = 2048;

const SEMVER = /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/;
const FINGERPRINT_ID = /^[0-9a-f]{16}$/;
const MAX_HANDSHAKE_BYTES = 1024 * 1024;
const DEVICE_TYPE_LIST = DEVICE_TYPES.map((value) => `"${value}"`).join("|");
const LIMITS_KEYS = new Set(["max_frame_bytes", "max_command_payload_bytes"]);
const TELEMETRY_KEYS = new Set([
	"uptime_ms",
	"free_heap_bytes",
	"largest_free_block_bytes",
	"rssi_dbm",
	"reset_reason",
]);
// Unknown extras are advisory: bound their shape before serialising so a
// hostile or accidental giant object cannot exhaust CPU, stack or storage.
const MAX_HANDSHAKE_EXTRA_KEYS = 64;
const MAX_HANDSHAKE_EXTRA_DEPTH = 4;
const MAX_HANDSHAKE_EXTRA_NODES = 128;
const UTF8_ENCODER = new TextEncoder();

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

function utf8ByteLength(text: string): number {
	return UTF8_ENCODER.encode(text).length;
}

/**
 * Iterative shape/size guard for an unknown extra value. Depth, node count and
 * string sizes are checked before JSON.stringify so nested/deep input cannot
 * blow the stack; cycles and non-JSON values (bigint, functions, symbols) are
 * rejected. Scalar roots and shallow JSON trees pass.
 */
function isBoundedExtraValue(value: unknown, maxBytes: number): boolean {
	const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
	const seen = new Set<object>();
	let nodes = 1;
	while (stack.length > 0) {
		const item = stack.pop() as { value: unknown; depth: number };
		const current = item.value;
		if (current === null) continue;
		switch (typeof current) {
			case "string":
				if (current.length > maxBytes || utf8ByteLength(current) > maxBytes) {
					return false;
				}
				continue;
			case "boolean":
			case "number":
				continue;
			case "object": {
				if (item.depth > MAX_HANDSHAKE_EXTRA_DEPTH) return false;
				const container = current as object;
				if (seen.has(container)) return false;
				seen.add(container);
				if (Array.isArray(container)) {
					if (nodes + container.length > MAX_HANDSHAKE_EXTRA_NODES) {
						return false;
					}
					nodes += container.length;
					for (let index = container.length - 1; index >= 0; index--) {
						stack.push({ value: container[index], depth: item.depth + 1 });
					}
					continue;
				}
				let keys = 0;
				for (const key in container) {
					if (!Object.hasOwn(container, key)) continue;
					keys++;
					nodes++;
					if (
						keys > MAX_HANDSHAKE_EXTRA_NODES ||
						nodes > MAX_HANDSHAKE_EXTRA_NODES ||
						key.length > maxBytes ||
						utf8ByteLength(key) > maxBytes
					) {
						return false;
					}
					let child: unknown;
					try {
						child = (container as Record<string, unknown>)[key];
					} catch {
						return false;
					}
					stack.push({ value: child, depth: item.depth + 1 });
				}
				continue;
			}
			default:
				return false;
		}
	}
	return true;
}

/**
 * Copies unknown keys from `source` into `out` while the serialized UTF-8 size
 * of `out` stays within `maxBytes`. Excess, oversized or too-complex extras are
 * skipped; known fields already present in `out` are never removed.
 */
function appendBoundedExtras(
	out: Record<string, unknown>,
	source: Record<string, unknown>,
	knownKeys: Set<string>,
	maxBytes: number,
): void {
	let examined = 0;
	for (const key in source) {
		if (!Object.hasOwn(source, key) || knownKeys.has(key)) continue;
		if (examined >= MAX_HANDSHAKE_EXTRA_KEYS) break;
		examined++;
		if (
			key.length > maxBytes ||
			utf8ByteLength(JSON.stringify(key)) > maxBytes
		) {
			continue;
		}
		try {
			const value = source[key];
			if (!isBoundedExtraValue(value, maxBytes)) continue;
			if (value === undefined) continue;
			Object.defineProperty(out, key, {
				value,
				enumerable: true,
				configurable: true,
				writable: true,
			});
			if (utf8ByteLength(JSON.stringify(out)) > maxBytes) {
				delete out[key];
			}
		} catch {
			/* hostile getters/non-serialisable values are dropped, not fatal */
		}
	}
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
	const out: Record<string, unknown> = {};
	if (value.uptime_ms !== undefined) {
		if (
			typeof value.uptime_ms !== "number" ||
			!Number.isSafeInteger(value.uptime_ms) ||
			value.uptime_ms < 0
		) {
			return undefined;
		}
		out.uptime_ms = value.uptime_ms;
	}
	if (value.free_heap_bytes !== undefined) {
		if (
			typeof value.free_heap_bytes !== "number" ||
			!Number.isSafeInteger(value.free_heap_bytes) ||
			value.free_heap_bytes < 0
		) {
			return undefined;
		}
		out.free_heap_bytes = value.free_heap_bytes;
	}
	if (value.largest_free_block_bytes !== undefined) {
		if (
			typeof value.largest_free_block_bytes !== "number" ||
			!Number.isSafeInteger(value.largest_free_block_bytes) ||
			value.largest_free_block_bytes < 0
		) {
			return undefined;
		}
		out.largest_free_block_bytes = value.largest_free_block_bytes;
	}
	if (value.rssi_dbm !== undefined) {
		if (
			typeof value.rssi_dbm !== "number" ||
			!Number.isSafeInteger(value.rssi_dbm)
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
		// The former zod transform kept the key with `undefined` when cleaning
		// left nothing; JSON serialisation drops it either way.
		out.reset_reason = cleaned.length > 0 ? cleaned : undefined;
	}
	// Unknown telemetry keys pass through while within the byte/shape budget:
	// newer firmware may add diagnostics without an older server rejecting the
	// device, but excess extras are dropped instead of stored/forwarded.
	appendBoundedExtras(
		out,
		value,
		TELEMETRY_KEYS,
		MAX_HANDSHAKE_TELEMETRY_BYTES,
	);
	return out as FirmwareTelemetry;
}

/** Mirrors zod's `received <type>` wording for invalid-type details. */
function receivedType(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (typeof value === "number" && Number.isNaN(value)) return "NaN";
	return typeof value;
}

function invalidInput(expected: string, value: unknown): string {
	return `Invalid input: expected ${expected}, received ${receivedType(value)}`;
}

/**
 * Emits the same per-constraint details as the former zod chain
 * `z.number().int().positive().max(N)` so server logs/close reasons stay
 * byte-compatible.
 */
function numberIssues(
	path: string,
	value: unknown,
	options: { positive?: boolean; max?: number } = {},
): string[] {
	if (typeof value !== "number") {
		return [`${path}: ${invalidInput("number", value)}`];
	}
	if (Number.isNaN(value)) {
		return [`${path}: Invalid input: expected number, received NaN`];
	}
	if (!Number.isFinite(value)) {
		return [`${path}: Invalid input: expected number, received number`];
	}
	if (!Number.isInteger(value)) {
		return [`${path}: Invalid input: expected int, received number`];
	}
	const issues: string[] = [];
	if (value > Number.MAX_SAFE_INTEGER) {
		issues.push(
			`${path}: Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`,
		);
	} else if (value < Number.MIN_SAFE_INTEGER) {
		issues.push(
			`${path}: Too small: expected int to be >=${Number.MIN_SAFE_INTEGER}`,
		);
	}
	if (options.positive && value <= 0) {
		issues.push(`${path}: Too small: expected number to be >0`);
	}
	if (options.max !== undefined && value > options.max) {
		issues.push(`${path}: Too big: expected number to be <=${options.max}`);
	}
	return issues;
}

function validateRequired(record: Record<string, unknown>): {
	issues: string[];
	limits?: FirmwareLimits;
} {
	const issues: string[] = [];

	issues.push(...numberIssues("protocol", record.protocol, { positive: true }));

	const firmwareVersion = record.firmware_version;
	if (typeof firmwareVersion !== "string") {
		issues.push(`firmware_version: ${invalidInput("string", firmwareVersion)}`);
	} else {
		if (firmwareVersion.length > 32) {
			issues.push(
				"firmware_version: Too big: expected string to have <=32 characters",
			);
		}
		if (!SEMVER.test(firmwareVersion)) {
			issues.push(
				`firmware_version: Invalid string: must match pattern ${SEMVER}`,
			);
		}
	}

	const deviceType = record.device_type;
	if (
		typeof deviceType !== "string" ||
		!(DEVICE_TYPES as readonly string[]).includes(deviceType)
	) {
		issues.push(
			`device_type: Invalid option: expected one of ${DEVICE_TYPE_LIST}`,
		);
	}

	const capabilities = record.capabilities as unknown[];
	for (let i = 0; i < capabilities.length; i++) {
		const entry = capabilities[i];
		if (typeof entry !== "string") {
			issues.push(`capabilities.${i}: ${invalidInput("string", entry)}`);
		} else if (entry.length < 1) {
			issues.push(
				`capabilities.${i}: Too small: expected string to have >=1 characters`,
			);
		} else if (entry.length > 64) {
			issues.push(
				`capabilities.${i}: Too big: expected string to have <=64 characters`,
			);
		}
	}
	if (capabilities.length < 1) {
		issues.push("capabilities: Too small: expected array to have >=1 items");
	} else if (capabilities.length > 128) {
		issues.push("capabilities: Too big: expected array to have <=128 items");
	}

	const rawLimits = record.limits;
	if (!isRecord(rawLimits)) {
		issues.push(`limits: ${invalidInput("object", rawLimits)}`);
		return { issues };
	}
	issues.push(
		...numberIssues("limits.max_frame_bytes", rawLimits.max_frame_bytes, {
			positive: true,
			max: MAX_HANDSHAKE_BYTES,
		}),
		...numberIssues(
			"limits.max_command_payload_bytes",
			rawLimits.max_command_payload_bytes,
			{ positive: true, max: MAX_HANDSHAKE_BYTES },
		),
	);
	if (issues.length > 0) return { issues };

	const limits: Record<string, unknown> = {
		max_frame_bytes: rawLimits.max_frame_bytes,
		max_command_payload_bytes: rawLimits.max_command_payload_bytes,
	};
	appendBoundedExtras(
		limits,
		rawLimits,
		LIMITS_KEYS,
		MAX_HANDSHAKE_LIMITS_BYTES,
	);
	return { issues, limits: limits as unknown as FirmwareLimits };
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
			...(flashSize !== undefined ? { flashSize } : {}),
			...(buildSeq !== undefined ? { buildSeq } : {}),
			...(trustSeq !== undefined ? { trustSeq } : {}),
			...(otaKeyIds ? { otaKeyIds } : {}),
			...(caIds ? { caIds } : {}),
			...(telemetry !== undefined ? { telemetry } : {}),
		},
	};
}
