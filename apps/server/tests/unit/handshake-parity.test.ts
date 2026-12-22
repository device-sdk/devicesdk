import { describe, expect, test } from "bun:test";
import {
	DEVICE_PROTOCOL_VERSION,
	DEVICE_TYPES,
	type FirmwareLimits,
	type FirmwareTelemetry,
	type HandshakeParseResult,
	type HandshakeRejectionCode,
	MAX_HANDSHAKE_LIMITS_BYTES,
	MAX_HANDSHAKE_TELEMETRY_BYTES,
	parseDeviceHandshake as parseCoreHandshake,
	parseFirmwareBuildSeq,
} from "@devicesdk/core";
import { z } from "zod";
import { HANDSHAKE_FIXTURES } from "../../../../packages/core/tests/handshake-fixtures";
import { parseDeviceHandshake as parseServerHandshake } from "../../src/foundation/firmwareCapabilities";

/**
 * The server now imports the shared core handshake parser, but this parity
 * suite stays as a regression guard over the 36 canonical fixtures: both the
 * core export and the server's re-export must accept/reject identically with
 * the same code and byte-identical message.
 */

type Expected = true | HandshakeRejectionCode;

// Legacy zod validator reconstructed from
// origin/main:apps/server/src/foundation/firmwareCapabilities.ts. It is kept
// only in this dev test so core's hardcoded zod-compatible wording is checked
// against the real zod messages; any zod/schema wording drift must fail here.
const legacySemver = /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/;
const legacyFingerprintId = /^[0-9a-f]{16}$/;

function legacySanitizeUint32(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
	return value >= 0 && value <= 0xffffffff ? value : undefined;
}

function legacySanitizeFingerprintIds(
	value: unknown,
	max: number,
): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const ids: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const id = entry.toLowerCase();
		if (!legacyFingerprintId.test(id) || ids.includes(id)) continue;
		ids.push(id);
		if (ids.length >= max) break;
	}
	return ids.length > 0 ? ids : undefined;
}

const LegacyHandshakeLimitsSchema = z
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

const LegacyHandshakeTelemetrySchema = z
	.object({
		uptime_ms: z.number().int().nonnegative().optional(),
		free_heap_bytes: z.number().int().nonnegative().optional(),
		largest_free_block_bytes: z.number().int().nonnegative().optional(),
		rssi_dbm: z.number().int().optional(),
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

const LegacyHandshakePayloadSchema = z
	.object({
		protocol: z.number().int().positive(),
		firmware_version: z.string().max(32).regex(legacySemver),
		device_type: z.enum(DEVICE_TYPES),
		capabilities: z.array(z.string().min(1).max(64)).min(1).max(128),
		flash_size: z
			.unknown()
			.optional()
			.transform((value) => {
				if (typeof value !== "number" || !Number.isInteger(value)) {
					return undefined;
				}
				return value > 0 && value <= 64 * 1024 * 1024 ? value : undefined;
			}),
		trust_seq: z.unknown().optional().transform(legacySanitizeUint32),
		ota_key_ids: z
			.unknown()
			.optional()
			.transform((value) => legacySanitizeFingerprintIds(value, 2)),
		ca_ids: z
			.unknown()
			.optional()
			.transform((value) => legacySanitizeFingerprintIds(value, 3)),
		limits: LegacyHandshakeLimitsSchema,
		telemetry: z
			.unknown()
			.optional()
			.transform((value) => {
				if (value === undefined) return undefined;
				const parsed = LegacyHandshakeTelemetrySchema.safeParse(value);
				return parsed.success ? parsed.data : undefined;
			}),
	})
	.passthrough();

function legacyHandshakeRejectionMessage(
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

function parseLegacyZodHandshake(payload: unknown): HandshakeParseResult {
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
			message: legacyHandshakeRejectionMessage(
				"firmware_too_old",
				`Missing: ${missing}.`,
			),
		};
	}

	const parsed = LegacyHandshakePayloadSchema.safeParse(record);
	if (!parsed.success) {
		return {
			ok: false,
			code: "invalid_handshake",
			message: legacyHandshakeRejectionMessage(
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
			message: legacyHandshakeRejectionMessage(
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

describe("handshake validator parity (core vs server)", () => {
	test("the shared table keeps all 36 canonical cases", () => {
		expect(HANDSHAKE_FIXTURES).toHaveLength(36);
	});

	test.each(
		HANDSHAKE_FIXTURES.map((fixture) => [fixture.name, fixture] as const),
	)("%s", (_name, fixture) => {
		const core = parseCoreHandshake(fixture.payload);
		const server = parseServerHandshake(fixture.payload);

		expect(core.ok).toBe(fixture.expected === true);
		expect(server.ok).toBe(fixture.expected === true);

		if (fixture.expected === true) {
			expect(core.ok).toBe(true);
			expect(server.ok).toBe(true);
			if (core.ok && server.ok) {
				expect(core.matrix).toEqual(server.matrix);
			}
			return;
		}

		expect(core.ok).toBe(false);
		expect(server.ok).toBe(false);
		if (!core.ok && !server.ok) {
			expect(core.code).toBe(fixture.expected as Expected);
			expect(server.code).toBe(core.code);
			expect(server.message).toBe(core.message);
			if (fixture.expected === "invalid_handshake") {
				expect(core.message).toStartWith("invalid firmware handshake: reflash");
				expect(core.message).toMatch(
					/(protocol|firmware_version|device_type|capabilities|limits)(\.[A-Za-z0-9_]+)*: /,
				);
			} else {
				expect(core.message).toBe(server.message);
			}
		}
	});
});

describe("handshake extras budget parity (core vs server)", () => {
	test("drops giant extras identically while keeping known fields", () => {
		const fixture = {
			protocol: DEVICE_PROTOCOL_VERSION,
			firmware_version: "0.4.0",
			device_type: "esp32c61",
			capabilities: ["reboot"],
			limits: {
				max_frame_bytes: 4608,
				max_command_payload_bytes: 4096,
				giant: "x".repeat(50_000),
			},
			telemetry: {
				uptime_ms: 9,
				reset_reason: "power_on",
				giant: "y".repeat(50_000),
			},
		};
		const core = parseCoreHandshake(fixture);
		const server = parseServerHandshake(fixture);
		expect(core.ok).toBe(true);
		expect(server.ok).toBe(true);
		if (!core.ok || !server.ok) return;
		expect(server.matrix).toEqual(core.matrix);
		expect(core.matrix.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		expect(core.matrix.telemetry).toEqual({
			uptime_ms: 9,
			reset_reason: "power_on",
		});
		const enc = new TextEncoder();
		expect(
			enc.encode(JSON.stringify(core.matrix.limits)).length,
		).toBeLessThanOrEqual(MAX_HANDSHAKE_LIMITS_BYTES);
		expect(
			enc.encode(JSON.stringify(core.matrix.telemetry)).length,
		).toBeLessThanOrEqual(MAX_HANDSHAKE_TELEMETRY_BYTES);
	});
});

describe("handshake validator parity against legacy zod schema (dev-only)", () => {
	test.each(
		HANDSHAKE_FIXTURES.map((fixture) => [fixture.name, fixture] as const),
	)("%s", (_name, fixture) => {
		const legacy = parseLegacyZodHandshake(fixture.payload);
		const core = parseCoreHandshake(fixture.payload);

		expect(legacy).toEqual(core);
		if (!legacy.ok && !core.ok) {
			expect(legacy.code).toBe(core.code);
			expect(legacy.message).toBe(core.message);
		}
	});
});
