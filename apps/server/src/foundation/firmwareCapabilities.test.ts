import { describe, expect, test } from "bun:test";
import { DEVICE_COMMAND_TYPES, DEVICE_PROTOCOL_VERSION } from "@devicesdk/core";
import {
	commandNotSupportedError,
	matrixFromDeviceRow,
	matrixSupportsCommand,
	matrixToDeviceColumns,
	parseDeviceHandshake,
	parsePersistedCapabilities,
	parsePersistedLimits,
	unknownCapabilities,
} from "./firmwareCapabilities";

const CAPS = ["reboot", "set_gpio_state", "get_pin_state"] as const;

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

describe("parseDeviceHandshake", () => {
	test("accepts a current handshake and returns the matrix", () => {
		const result = parseDeviceHandshake(payload());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.protocol).toBe(DEVICE_PROTOCOL_VERSION);
		expect(result.matrix.capabilities).toEqual([...CAPS]);
		expect(result.matrix.limits.max_frame_bytes).toBe(4608);
	});

	test("keeps the optional flash size and the derived ota capability", () => {
		const result = parseDeviceHandshake(
			payload({ flash_size: 8_388_608, capabilities: [...CAPS, "ota"] }),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.flashSize).toBe(8_388_608);
		expect(result.matrix.capabilities).toContain("ota");

		const withoutSize = parseDeviceHandshake(payload());
		expect(withoutSize.ok).toBe(true);
		if (!withoutSize.ok) return;
		expect(withoutSize.matrix.flashSize).toBeUndefined();
	});

	test("drops a nonsensical flash size without rejecting the handshake", () => {
		for (const value of [0, -1, 128 * 1024 * 1024, "8MB", 1.5]) {
			const result = parseDeviceHandshake(payload({ flash_size: value }));
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.matrix.flashSize).toBeUndefined();
		}
	});

	test("parses build_seq from the canonical version suffix only", () => {
		const withSeq = parseDeviceHandshake(
			payload({ firmware_version: "0.3.3+0000000042" }),
		);
		expect(withSeq.ok).toBe(true);
		if (!withSeq.ok) return;
		expect(withSeq.matrix.buildSeq).toBe(42);

		for (const version of [
			"0.3.3",
			"0.3.3+42",
			"0.3.3+000000004",
			"0.3.3+00000000001",
			"0.3.3+4294967296",
		]) {
			const result = parseDeviceHandshake(
				payload({ firmware_version: version }),
			);
			expect(result.ok).toBe(true);
			if (!result.ok) continue;
			expect(result.matrix.buildSeq).toBeUndefined();
		}
	});

	test("keeps optional trust state and filters malformed ids in isolation", () => {
		const valid = parseDeviceHandshake(
			payload({
				trust_seq: 7,
				ota_key_ids: ["ba7816bf8f01cfea", "BA7816BF8F01CFEA", "not-hex"],
				ca_ids: ["0123456789abcdef", 42, "aaaaaaaaaaaaaaaa"],
			}),
		);
		expect(valid.ok).toBe(true);
		if (!valid.ok) return;
		expect(valid.matrix.trustSeq).toBe(7);
		expect(valid.matrix.otaKeyIds).toEqual(["ba7816bf8f01cfea"]);
		expect(valid.matrix.caIds).toEqual([
			"0123456789abcdef",
			"aaaaaaaaaaaaaaaa",
		]);

		const malformed = parseDeviceHandshake(
			payload({
				trust_seq: "7",
				ota_key_ids: "nope",
				ca_ids: [{ id: "x" }],
			}),
		);
		expect(malformed.ok).toBe(true);
		if (!malformed.ok) return;
		expect(malformed.matrix.trustSeq).toBeUndefined();
		expect(malformed.matrix.otaKeyIds).toBeUndefined();
		expect(malformed.matrix.caIds).toBeUndefined();
	});

	test("caps trust id arrays at the slot counts", () => {
		const result = parseDeviceHandshake(
			payload({
				ota_key_ids: [
					"0000000000000001",
					"0000000000000002",
					"0000000000000003",
				],
				ca_ids: [
					"0000000000000011",
					"0000000000000012",
					"0000000000000013",
					"0000000000000014",
				],
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.otaKeyIds).toHaveLength(2);
		expect(result.matrix.caIds).toHaveLength(3);
	});

	test("keeps optional telemetry and accepts handshakes without it", () => {
		const withTelemetry = parseDeviceHandshake(
			payload({
				telemetry: {
					uptime_ms: 1234,
					free_heap_bytes: 45678,
					rssi_dbm: -61,
					reset_reason: "watchdog",
				},
			}),
		);
		expect(withTelemetry.ok).toBe(true);
		if (!withTelemetry.ok) return;
		expect(withTelemetry.matrix.telemetry).toEqual({
			uptime_ms: 1234,
			free_heap_bytes: 45678,
			rssi_dbm: -61,
			reset_reason: "watchdog",
		});

		const withoutTelemetry = parseDeviceHandshake(payload());
		expect(withoutTelemetry.ok).toBe(true);
		if (!withoutTelemetry.ok) return;
		expect(withoutTelemetry.matrix.telemetry).toBeUndefined();
	});

	test("sanitises the device-supplied reset reason", () => {
		const parsed = parseDeviceHandshake(
			payload({
				telemetry: {
					uptime_ms: 1,
					largest_free_block_bytes: 4096,
					reset_reason: "<B>Power On</B>!",
				},
			}),
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.matrix.telemetry).toEqual({
			uptime_ms: 1,
			largest_free_block_bytes: 4096,
			reset_reason: "bpoweronb",
		});

		const onlyGarbage = parseDeviceHandshake(
			payload({ telemetry: { reset_reason: "<img src=x>" } }),
		);
		expect(onlyGarbage.ok).toBe(true);
		if (!onlyGarbage.ok) return;
		// Cleaning leaves "imgsrcx" (letters kept); punctuation/space dropped.
		expect(onlyGarbage.matrix.telemetry?.reset_reason).toBe("imgsrcx");

		// Over-long reasons are truncated to the 32-char contract, not rejected:
		// the rest of the telemetry is still useful.
		const long = parseDeviceHandshake(
			payload({ telemetry: { uptime_ms: 5, reset_reason: "x".repeat(64) } }),
		);
		expect(long.ok).toBe(true);
		if (!long.ok) return;
		expect(long.matrix.telemetry?.uptime_ms).toBe(5);
		expect(long.matrix.telemetry?.reset_reason).toBe("x".repeat(32));
	});

	test("ignores unknown telemetry fields from newer firmware", () => {
		const result = parseDeviceHandshake(
			payload({ telemetry: { uptime_ms: 1, future_field: "x" } }),
		);
		expect(result.ok).toBe(true);
	});

	test("ignores malformed telemetry instead of rejecting the handshake", () => {
		// A negative uptime or a wrong type is advisory data: the device stays
		// connected and the bad object is dropped. (An over-long reset_reason
		// is truncated instead; see the sanitisation test.)
		for (const telemetry of [{ uptime_ms: -1 }, { rssi_dbm: "loud" }]) {
			const result = parseDeviceHandshake(payload({ telemetry }));
			expect(result.ok).toBe(true);
			if (!result.ok) return;
			expect(result.matrix.telemetry).toBeUndefined();
		}
	});

	test("rejects legacy firmware without protocol/capabilities as too old", () => {
		const result = parseDeviceHandshake({
			firmware_version: "0.3.2",
			device_type: "esp32c61",
		});
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.code).toBe("firmware_too_old");
		expect(result.message).toContain("firmware too old");
		expect(result.message).toContain("reflash");
	});

	test("rejects an empty payload (legacy firmware sends none)", () => {
		const result = parseDeviceHandshake({});
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.code).toBe("firmware_too_old");
	});

	test("rejects a protocol version the server does not speak", () => {
		const result = parseDeviceHandshake(payload({ protocol: 99 }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.code).toBe("protocol_mismatch");
		expect(result.message).toContain("protocol 99");
	});

	test("rejects a malformed capability list and limits", () => {
		for (const bad of [
			payload({ capabilities: [] }),
			payload({ capabilities: ["ok", 3] }),
			payload({ limits: { max_frame_bytes: -1 } }),
			payload({ firmware_version: "latest" }),
			payload({ device_type: "arduino" }),
		]) {
			const result = parseDeviceHandshake(bad);
			expect(result.ok).toBe(false);
			if (result.ok) return;
			expect(result.code).toBe("invalid_handshake");
			expect(result.message).toContain("reflash");
		}
	});

	test("tolerates unknown extra fields and unknown capability names", () => {
		const result = parseDeviceHandshake(
			payload({ extra: true, capabilities: [...CAPS, "future_command"] }),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.capabilities).toContain("future_command");
	});

	test("accepts a newer firmware with up to 128 capabilities", () => {
		const many = Array.from({ length: 128 }, (_, i) => `future_command_${i}`);
		const result = parseDeviceHandshake(payload({ capabilities: many }));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.capabilities).toHaveLength(128);
		const tooMany = Array.from({ length: 129 }, (_, i) => `future_${i}`);
		expect(parseDeviceHandshake(payload({ capabilities: tooMany })).ok).toBe(
			false,
		);
	});

	test("deduplicates capability names", () => {
		const result = parseDeviceHandshake(
			payload({ capabilities: ["reboot", "reboot", "i2c_scan", "i2c_scan"] }),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.matrix.capabilities).toEqual(["reboot", "i2c_scan"]);
	});

	test("unknownCapabilities lists forward-compat names", () => {
		const result = parseDeviceHandshake(
			payload({ capabilities: ["reboot", "ota", "future_command"] }),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(unknownCapabilities(result.matrix)).toEqual(["future_command"]);
		expect(unknownCapabilities(null)).toEqual([]);
	});
});

describe("capability gating helpers", () => {
	const matrix = {
		protocol: DEVICE_PROTOCOL_VERSION,
		firmwareVersion: "0.4.0",
		deviceType: "esp32c61" as const,
		capabilities: [...CAPS],
		limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
	};

	test("matrixSupportsCommand only allows announced names", () => {
		expect(matrixSupportsCommand(matrix, "reboot")).toBe(true);
		expect(matrixSupportsCommand(matrix, "i2c_scan")).toBe(false);
		expect(matrixSupportsCommand(null, "reboot")).toBe(false);
	});

	test("commandNotSupportedError is actionable", () => {
		const error = commandNotSupportedError(matrix, "i2c_scan");
		expect(error.code).toBe("command_not_supported");
		expect(error.message).toContain("i2c_scan");
		expect(error.hint).toContain("devicesdk flash");
		expect(error.hint).toContain("reboot");
	});

	test("commandNotSupportedError explains a missing handshake", () => {
		const error = commandNotSupportedError(null, "i2c_scan");
		expect(error.hint).toContain("Reconnect");
	});

	test("matrix round-trips through the devices columns", () => {
		const columns = matrixToDeviceColumns(matrix);
		expect(columns.protocol).toBe(1);
		const back = matrixFromDeviceRow({
			protocol: columns.protocol,
			capabilities: columns.capabilities,
			limits: columns.limits,
			firmware_version: "0.4.0",
			device_type: "esp32c61",
		});
		expect(back?.capabilities).toEqual([...CAPS]);
		expect(back?.limits.max_frame_bytes).toBe(4608);
	});

	test("matrixFromDeviceRow returns null for legacy or junk rows", () => {
		expect(matrixFromDeviceRow(null)).toBeNull();
		expect(matrixFromDeviceRow({ protocol: null })).toBeNull();
		expect(
			matrixFromDeviceRow({
				protocol: 1,
				capabilities: "not json",
				limits: "{}",
				firmware_version: "0.4.0",
				device_type: "esp32c61",
			}),
		).toBeNull();
	});

	test("persisted helpers tolerate junk", () => {
		expect(parsePersistedCapabilities(null)).toEqual([]);
		expect(parsePersistedCapabilities('["reboot",3]')).toEqual(["reboot"]);
		expect(parsePersistedCapabilities("nope")).toEqual([]);
		expect(parsePersistedLimits(null)).toBeNull();
		expect(parsePersistedLimits("{}")).toBeNull();
		expect(
			parsePersistedLimits(
				'{"max_frame_bytes":4608,"max_command_payload_bytes":4096}',
			),
		).toEqual({ max_frame_bytes: 4608, max_command_payload_bytes: 4096 });
	});

	test("DEVICE_COMMAND_TYPES has no duplicates", () => {
		expect(new Set(DEVICE_COMMAND_TYPES).size).toBe(
			DEVICE_COMMAND_TYPES.length,
		);
	});
});
