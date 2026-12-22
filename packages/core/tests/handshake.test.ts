import { describe, expect, test } from "vitest";
import {
	handshakeRejectionMessage,
	MAX_HANDSHAKE_LIMITS_BYTES,
	MAX_HANDSHAKE_TELEMETRY_BYTES,
	parseDeviceHandshake,
	WS_CLOSE_FIRMWARE_TOO_OLD,
	WS_MAX_PAYLOAD_BYTES,
} from "../src/handshake.js";
import {
	buildDeviceConnectedFrame,
	DEVICE_PROTOCOL_VERSION,
} from "../src/responses.js";

const CAPS = ["reboot", "set_gpio_state", "get_pin_state"];

function payload(overrides: Record<string, unknown> = {}) {
	return {
		protocol: DEVICE_PROTOCOL_VERSION,
		firmware_version: "0.4.0",
		device_type: "esp32c61",
		capabilities: [...CAPS],
		limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
		...overrides,
	};
}

describe("shared device handshake validation", () => {
	test("accepts the shared frame builder output", () => {
		const frame = buildDeviceConnectedFrame({
			firmwareVersion: "0.4.0-simulator",
			deviceType: "esp32c61",
		});
		const result = parseDeviceHandshake(frame.payload);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.protocol).toBe(DEVICE_PROTOCOL_VERSION);
		expect(result.matrix.firmwareVersion).toBe("0.4.0-simulator");
		expect(result.matrix.deviceType).toBe("esp32c61");
		expect(result.matrix.capabilities.length).toBeGreaterThan(0);
		expect(result.matrix.limits.max_frame_bytes).toBe(4608);
		expect(WS_CLOSE_FIRMWARE_TOO_OLD).toBe(4400);
	});

	test("rejects missing protocol or capabilities as firmware_too_old", () => {
		for (const bad of [
			{},
			{ protocol: 1 },
			{ capabilities: ["reboot"] },
			{ protocol: "1", capabilities: ["reboot"] },
		]) {
			const result = parseDeviceHandshake(bad);
			expect(result.ok).toBe(false);
			if (result.ok) continue;
			expect(result.code).toBe("firmware_too_old");
			expect(result.message).toContain("firmware too old");
			expect(result.message).toContain("reflash");
		}
	});

	test("rejects missing or malformed required fields as invalid_handshake", () => {
		for (const bad of [
			payload({ firmware_version: undefined }),
			payload({ firmware_version: "latest" }),
			payload({ device_type: "arduino" }),
			payload({ capabilities: [] }),
			payload({ capabilities: ["ok", 3] }),
			payload({ limits: undefined }),
			payload({ limits: { max_frame_bytes: -1 } }),
			payload({ limits: { max_frame_bytes: 4608 } }),
			payload({ protocol: 0 }),
		]) {
			const result = parseDeviceHandshake(bad);
			expect(result.ok).toBe(false);
			if (result.ok) continue;
			expect(result.code).toBe("invalid_handshake");
			expect(result.message).toContain("invalid firmware handshake");
			expect(result.message).toContain("reflash");
		}
	});

	test("formats invalid details as path: message", () => {
		const result = parseDeviceHandshake(
			payload({ limits: { max_frame_bytes: 0, max_command_payload_bytes: 0 } }),
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.message).toContain(
			"limits.max_frame_bytes: Too small: expected number to be >0",
		);
		expect(result.message).toContain(
			"limits.max_command_payload_bytes: Too small: expected number to be >0",
		);
	});

	test("rejects a protocol mismatch with the version detail", () => {
		const result = parseDeviceHandshake(payload({ protocol: 99 }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.code).toBe("protocol_mismatch");
		expect(result.message).toBe(
			handshakeRejectionMessage(
				"protocol_mismatch",
				`Device speaks protocol 99, this server speaks ${DEVICE_PROTOCOL_VERSION}.`,
			),
		);
	});

	test("sanitises optional fields in isolation and derives build_seq", () => {
		const result = parseDeviceHandshake(
			payload({
				firmware_version: "0.3.3+0000000042",
				flash_size: 8_388_608,
				trust_seq: 7,
				ota_key_ids: ["BA7816BF8F01CFEA", "bad"],
				ca_ids: ["0123456789abcdef", 42],
				telemetry: {
					uptime_ms: 1234,
					largest_free_block_bytes: 4096,
					reset_reason: "<B>Power On</B>!",
					unknown: "ignored",
				},
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.buildSeq).toBe(42);
		expect(result.matrix.flashSize).toBe(8_388_608);
		expect(result.matrix.trustSeq).toBe(7);
		expect(result.matrix.otaKeyIds).toEqual(["ba7816bf8f01cfea"]);
		expect(result.matrix.caIds).toEqual(["0123456789abcdef"]);
		expect(result.matrix.telemetry).toEqual({
			uptime_ms: 1234,
			largest_free_block_bytes: 4096,
			reset_reason: "bpoweronb",
			unknown: "ignored",
		});
	});

	test("drops malformed advisory fields without rejecting the handshake", () => {
		const result = parseDeviceHandshake(
			payload({
				flash_size: "8MB",
				trust_seq: "7",
				ota_key_ids: "nope",
				ca_ids: [{ id: "x" }],
				telemetry: { rssi_dbm: "loud" },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.flashSize).toBeUndefined();
		expect(result.matrix.trustSeq).toBeUndefined();
		expect(result.matrix.otaKeyIds).toBeUndefined();
		expect(result.matrix.caIds).toBeUndefined();
		expect(result.matrix.telemetry).toBeUndefined();
	});
});

const utf8Bytes = (value: unknown) =>
	new TextEncoder().encode(JSON.stringify(value)).length;

describe("handshake extras budget", () => {
	test("exports the shared frame and extras budgets", () => {
		expect(WS_MAX_PAYLOAD_BYTES).toBe(64 * 1024);
		expect(MAX_HANDSHAKE_LIMITS_BYTES).toBe(1024);
		expect(MAX_HANDSHAKE_TELEMETRY_BYTES).toBe(2048);
		expect(MAX_HANDSHAKE_LIMITS_BYTES).toBeLessThan(WS_MAX_PAYLOAD_BYTES);
		expect(MAX_HANDSHAKE_TELEMETRY_BYTES).toBeLessThan(WS_MAX_PAYLOAD_BYTES);
	});

	test("keeps small unknown keys in limits and telemetry", () => {
		const result = parseDeviceHandshake(
			payload({
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					future_limit: 123,
				},
				telemetry: { uptime_ms: 7, future_metric: { ok: true } },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
			future_limit: 123,
		});
		expect(result.matrix.telemetry).toEqual({
			uptime_ms: 7,
			future_metric: { ok: true },
		});
	});

	test("drops oversized unknown extras but keeps known fields and accepts the device", () => {
		const result = parseDeviceHandshake(
			payload({
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					giant: "x".repeat(100_000),
				},
				telemetry: {
					uptime_ms: 1234,
					reset_reason: "power_on",
					giant: "y".repeat(100_000),
				},
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		expect(result.matrix.telemetry).toEqual({
			uptime_ms: 1234,
			reset_reason: "power_on",
		});
		expect("giant" in result.matrix.limits).toBe(false);
		expect("giant" in (result.matrix.telemetry ?? {})).toBe(false);
		expect(utf8Bytes(result.matrix.limits)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_LIMITS_BYTES,
		);
		expect(utf8Bytes(result.matrix.telemetry)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_TELEMETRY_BYTES,
		);
	});

	test("caps excessive key counts and keeps serialized budgets", () => {
		const many = (prefix: string) =>
			Object.fromEntries(
				Array.from({ length: 500 }, (_, index) => [`${prefix}_${index}`, "x"]),
			);
		const result = parseDeviceHandshake(
			payload({
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					...many("limit"),
				},
				telemetry: { uptime_ms: 1, ...many("metric") },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.limits.max_frame_bytes).toBe(4608);
		expect(result.matrix.telemetry?.uptime_ms).toBe(1);
		expect(Object.keys(result.matrix.limits).length).toBeLessThanOrEqual(
			2 + 64,
		);
		expect(
			Object.keys(result.matrix.telemetry ?? {}).length,
		).toBeLessThanOrEqual(1 + 64);
		expect(utf8Bytes(result.matrix.limits)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_LIMITS_BYTES,
		);
		expect(utf8Bytes(result.matrix.telemetry)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_TELEMETRY_BYTES,
		);
	});

	test("drops overly deep or cyclic unknown extras without throwing", () => {
		let deep: Record<string, unknown> = { leaf: 1 };
		for (let i = 0; i < 10_000; i++) deep = { nested: deep };
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		const result = parseDeviceHandshake(
			payload({
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					deep,
					cyclic,
				},
				telemetry: { uptime_ms: 2, deep, cyclic },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		expect(result.matrix.telemetry).toEqual({ uptime_ms: 2 });
	});

	test("measures the budget in UTF-8 bytes, not string length", () => {
		const result = parseDeviceHandshake(
			payload({
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					// 500 two-byte chars = 1000 bytes; plus the wrapper exceeds 1024.
					wide: "é".repeat(500),
				},
				telemetry: {
					uptime_ms: 3,
					tooWide: "é".repeat(1100),
					big: "é".repeat(400),
				},
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(utf8Bytes(result.matrix.limits)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_LIMITS_BYTES,
		);
		expect(utf8Bytes(result.matrix.telemetry)).toBeLessThanOrEqual(
			MAX_HANDSHAKE_TELEMETRY_BYTES,
		);
		// 800 bytes fits telemetry (2048) but not limits once the 58-byte base
		// and key wrapper are counted; 2200 bytes exceeds telemetry on its own.
		expect(result.matrix.telemetry).toEqual({
			uptime_ms: 3,
			big: "é".repeat(400),
		});
		expect("tooWide" in (result.matrix.telemetry ?? {})).toBe(false);
		expect("wide" in result.matrix.limits).toBe(false);
	});
});
