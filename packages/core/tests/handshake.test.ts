import { describe, expect, test } from "vitest";
import {
	handshakeRejectionMessage,
	parseDeviceHandshake,
	WS_CLOSE_FIRMWARE_TOO_OLD,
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
