import { describe, expect, test } from "vitest";
import {
	buildDeviceConnectedFrame,
	DEVICE_PROTOCOL_VERSION,
	type DeviceConnected,
} from "../src/responses";

// The handshake is mandatory but extended additively: optional telemetry must
// never change the shape older servers already parse, and must be omitted
// entirely when the emitter has nothing to report.

describe("buildDeviceConnectedFrame", () => {
	test("builds the mandatory handshake without telemetry by default", () => {
		const frame = buildDeviceConnectedFrame({
			firmwareVersion: "0.6.2",
			deviceType: "pico2-w",
		});

		expect(frame.type).toBe("device_connected");
		expect(frame.payload.protocol).toBe(DEVICE_PROTOCOL_VERSION);
		expect(frame.payload.capabilities.length).toBeGreaterThan(0);
		expect(frame.payload.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		expect("telemetry" in frame.payload).toBe(false);
	});

	test("includes optional telemetry when supplied", () => {
		const frame = buildDeviceConnectedFrame({
			firmwareVersion: "0.6.2",
			deviceType: "pico-w",
			telemetry: {
				uptime_ms: 1234,
				free_heap_bytes: 45678,
				rssi_dbm: -60,
				reset_reason: "watchdog",
			},
		});

		expect(frame.payload.telemetry).toEqual({
			uptime_ms: 1234,
			free_heap_bytes: 45678,
			rssi_dbm: -60,
			reset_reason: "watchdog",
		});
	});

	test("serialises telemetry only when present", () => {
		const without = JSON.parse(
			JSON.stringify(
				buildDeviceConnectedFrame({
					firmwareVersion: "0.6.2",
					deviceType: "esp32c61",
				}),
			),
		) as DeviceConnected;
		expect(without.payload.telemetry).toBeUndefined();

		const withTelemetry = JSON.parse(
			JSON.stringify(
				buildDeviceConnectedFrame({
					firmwareVersion: "0.6.2",
					deviceType: "esp32c61",
					telemetry: { uptime_ms: 1 },
				}),
			),
		) as DeviceConnected;
		expect(withTelemetry.payload.telemetry).toEqual({ uptime_ms: 1 });
	});
});
