import { describe, expect, test } from "bun:test";
import {
	DEVICE_PROTOCOL_VERSION,
	type HandshakeRejectionCode,
	parseDeviceHandshake as parseCoreHandshake,
} from "@devicesdk/core";
import { parseDeviceHandshake as parseServerHandshake } from "../../src/foundation/firmwareCapabilities";

/**
 * The dev CLI uses the core handshake parser while the server keeps its zod
 * validator. Both must make the same accept/reject decision with the same
 * rejection code for every fixture.
 *
 * Detail wording for `invalid_handshake` can differ (the core package has no
 * zod dependency and validates manually), but both format details as
 * `path: message`; `firmware_too_old` and `protocol_mismatch` messages are
 * byte-identical because they share the same rejection-message contract.
 */

type Expected = true | HandshakeRejectionCode;

interface HandshakeFixture {
	name: string;
	payload: unknown;
	expected: Expected;
}

const MAX_LIMIT = 1024 * 1024;

function base(): Record<string, unknown> {
	return {
		protocol: DEVICE_PROTOCOL_VERSION,
		firmware_version: "0.4.0",
		device_type: "esp32c61",
		capabilities: ["reboot", "set_gpio_state"],
		limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
	};
}

function without(...keys: string[]): Record<string, unknown> {
	const payload = base();
	for (const key of keys) delete payload[key];
	return payload;
}

function withLimits(limits: unknown): Record<string, unknown> {
	return { ...base(), limits };
}

const fixtures: HandshakeFixture[] = [
	// Valid frames.
	{ name: "valid minimal frame", payload: base(), expected: true },
	{
		name: "valid frame at limit boundaries",
		payload: {
			...base(),
			firmware_version: `0.4.0-${"a".repeat(26)}`,
			device_type: "pico2-w",
			capabilities: ["reboot", "future_command", "reboot"],
			limits: {
				max_frame_bytes: MAX_LIMIT,
				max_command_payload_bytes: MAX_LIMIT,
			},
		},
		expected: true,
	},
	{
		name: "valid frame with advisory fields",
		payload: {
			...base(),
			firmware_version: "0.3.3+0000000042",
			flash_size: 8_388_608,
			trust_seq: 7,
			ota_key_ids: ["BA7816BF8F01CFEA", "bad"],
			ca_ids: ["0123456789abcdef", 42],
			telemetry: {
				uptime_ms: 1234,
				free_heap_bytes: 45_678,
				largest_free_block_bytes: 4096,
				rssi_dbm: -60,
				reset_reason: "<B>Power On</B>!",
			},
		},
		expected: true,
	},
	{
		name: "valid frame drops malformed advisory fields",
		payload: {
			...base(),
			flash_size: "8MB",
			trust_seq: "7",
			ota_key_ids: "nope",
			ca_ids: [{ id: "x" }],
			telemetry: { rssi_dbm: "loud" },
		},
		expected: true,
	},

	// Missing required fields (legacy frames stay firmware_too_old).
	{
		name: "missing protocol",
		payload: without("protocol"),
		expected: "firmware_too_old",
	},
	{
		name: "missing capabilities",
		payload: without("capabilities"),
		expected: "firmware_too_old",
	},
	{
		name: "missing protocol and capabilities",
		payload: { device_type: "esp32c61" },
		expected: "firmware_too_old",
	},
	{ name: "null payload", payload: null, expected: "firmware_too_old" },
	{ name: "array payload", payload: [], expected: "firmware_too_old" },
	{
		name: "missing firmware_version",
		payload: without("firmware_version"),
		expected: "invalid_handshake",
	},
	{
		name: "missing device_type",
		payload: without("device_type"),
		expected: "invalid_handshake",
	},
	{
		name: "missing limits",
		payload: without("limits"),
		expected: "invalid_handshake",
	},

	// Values outside the accepted ranges/types.
	{
		name: "protocol as string",
		payload: { ...base(), protocol: "1" },
		expected: "firmware_too_old",
	},
	{
		name: "protocol zero",
		payload: { ...base(), protocol: 0 },
		expected: "invalid_handshake",
	},
	{
		name: "negative protocol",
		payload: { ...base(), protocol: -1 },
		expected: "invalid_handshake",
	},
	{
		name: "fractional protocol",
		payload: { ...base(), protocol: 1.5 },
		expected: "invalid_handshake",
	},
	{
		name: "protocol version mismatch",
		payload: { ...base(), protocol: 99 },
		expected: "protocol_mismatch",
	},
	{
		name: "firmware version not semver",
		payload: { ...base(), firmware_version: "latest" },
		expected: "invalid_handshake",
	},
	{
		name: "firmware version too long",
		payload: { ...base(), firmware_version: `0.4.0-${"a".repeat(27)}` },
		expected: "invalid_handshake",
	},
	{
		name: "firmware version wrong type",
		payload: { ...base(), firmware_version: 400 },
		expected: "invalid_handshake",
	},
	{
		name: "unknown device_type",
		payload: { ...base(), device_type: "arduino" },
		expected: "invalid_handshake",
	},
	{
		name: "empty capabilities",
		payload: { ...base(), capabilities: [] },
		expected: "invalid_handshake",
	},
	{
		name: "too many capabilities",
		payload: {
			...base(),
			capabilities: Array.from({ length: 129 }, (_, i) => `cmd_${i}`),
		},
		expected: "invalid_handshake",
	},
	{
		name: "empty capability name",
		payload: { ...base(), capabilities: [""] },
		expected: "invalid_handshake",
	},
	{
		name: "capability name too long",
		payload: { ...base(), capabilities: ["x".repeat(65)] },
		expected: "invalid_handshake",
	},
	{
		name: "non-string capability",
		payload: { ...base(), capabilities: ["reboot", 42] },
		expected: "invalid_handshake",
	},
	{
		name: "limits as array",
		payload: withLimits([]),
		expected: "invalid_handshake",
	},
	{
		name: "limits as string",
		payload: withLimits("limits"),
		expected: "invalid_handshake",
	},
	{
		name: "max_frame_bytes zero",
		payload: withLimits({
			max_frame_bytes: 0,
			max_command_payload_bytes: 4096,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "max_frame_bytes negative",
		payload: withLimits({
			max_frame_bytes: -1,
			max_command_payload_bytes: 4096,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "max_frame_bytes fractional",
		payload: withLimits({
			max_frame_bytes: 1.5,
			max_command_payload_bytes: 4096,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "max_frame_bytes above limit",
		payload: withLimits({
			max_frame_bytes: MAX_LIMIT + 1,
			max_command_payload_bytes: 4096,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "max_command_payload_bytes zero",
		payload: withLimits({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 0,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "max_command_payload_bytes above limit",
		payload: withLimits({
			max_frame_bytes: 4608,
			max_command_payload_bytes: MAX_LIMIT + 1,
		}),
		expected: "invalid_handshake",
	},
	{
		name: "missing max_command_payload_bytes",
		payload: withLimits({ max_frame_bytes: 4608 }),
		expected: "invalid_handshake",
	},
	{
		name: "max_frame_bytes wrong type",
		payload: withLimits({
			max_frame_bytes: "4608",
			max_command_payload_bytes: 4096,
		}),
		expected: "invalid_handshake",
	},
];

describe("handshake validator parity (core vs server)", () => {
	test.each(
		fixtures.map((fixture) => [fixture.name, fixture] as const),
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
			expect(core.code).toBe(fixture.expected);
			expect(server.code).toBe(core.code);
			if (fixture.expected === "invalid_handshake") {
				expect(core.message).toStartWith("invalid firmware handshake: reflash");
				expect(server.message).toStartWith(
					"invalid firmware handshake: reflash",
				);
				expect(core.message).toMatch(
					/(protocol|firmware_version|device_type|capabilities|limits)(\.[A-Za-z0-9_]+)*: /,
				);
			} else {
				expect(core.message).toBe(server.message);
			}
		}
	});
});
