import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	DEVICE_PROTOCOL_VERSION,
	MAX_HANDSHAKE_LIMITS_BYTES,
	MAX_HANDSHAKE_TELEMETRY_BYTES,
	WS_MAX_PAYLOAD_BYTES,
} from "@devicesdk/core";
import { type DeviceSim, deviceScriptSource, TestServer } from "../harness";

/**
 * Receive-side WebSocket framing limits. The server must accept a legitimate
 * frame at the shared cap and drop anything larger at transport level without
 * dispatching it; giant unknown handshake extras are filtered by the shared
 * parser instead of rejecting the device or bloating SQLite/status.
 */

const SCRIPT = deviceScriptSource("Entry");

let srv: TestServer;

beforeAll(async () => {
	srv = await TestServer.start();
});

afterAll(async () => {
	await srv.stop();
});

async function setupDevice(slug: string): Promise<string> {
	const auth = await srv.register({
		email: `${slug}-${crypto.randomUUID()}@example.com`,
	});
	const project = await srv.post("/v1/projects", {
		token: auth.token,
		body: { project_slug: slug },
	});
	expect(project.status).toBe(201);
	const device = await srv.post(`/v1/projects/${slug}/devices`, {
		token: auth.token,
		body: { device_id: "dev", name: "WS Limits" },
	});
	expect(device.status).toBe(201);
	const deployed = await srv.put(`/v1/projects/${slug}/devices/dev/script`, {
		token: auth.token,
		body: { script: SCRIPT, entrypoint: "Entry" },
	});
	expect(deployed.status).toBe(201);
	return auth.token;
}

async function waitClosed(device: DeviceSim, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!device.closed && Date.now() < deadline) await Bun.sleep(10);
	expect(device.closed).toBe(true);
}

async function waitStatus(
	slug: string,
	token: string,
	predicate: (result: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown>> {
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		const res = await srv.get(`/v1/projects/${slug}/devices/dev/status`, {
			token,
		});
		if (res.status === 200) {
			const result = (res.body as { result: Record<string, unknown> }).result;
			if (predicate(result)) return result;
		}
		await Bun.sleep(20);
	}
	throw new Error("device status condition timed out");
}

describe("WebSocket payload limit (server)", () => {
	test("accepts a frame at the cap and closes above it", async () => {
		const token = await setupDevice("wslimit");
		const device = await srv.connectDevice(token, "wslimit", "dev");
		const prefix = '{"type":"ping","pad":"';
		const suffix = '"}';
		device.sendRaw(
			prefix +
				"x".repeat(WS_MAX_PAYLOAD_BYTES - prefix.length - suffix.length) +
				suffix,
		);
		await Bun.sleep(150);
		expect(device.closed).toBe(false);

		// One byte over the shared budget: Bun drops the frame and closes the
		// socket before the message handler ever sees it.
		device.sendRaw("x".repeat(WS_MAX_PAYLOAD_BYTES + 1));
		await waitClosed(device);
		expect(device.closeCode).toBe(1006);

		const status = await waitStatus(
			"wslimit",
			token,
			(result) => result.connected === false,
		);
		expect(status.connected).toBe(false);
	});

	test("giant handshake extras are dropped and the device stays connected", async () => {
		const token = await setupDevice("wshandshake");
		const device = await srv.connectDevice(token, "wshandshake", "dev");
		const frame = {
			type: "device_connected",
			payload: {
				protocol: DEVICE_PROTOCOL_VERSION,
				firmware_version: "0.4.0",
				device_type: "esp32c61",
				capabilities: ["reboot", "set_gpio_state"],
				limits: {
					max_frame_bytes: 4608,
					max_command_payload_bytes: 4096,
					future_big: "L".repeat(20_000),
				},
				telemetry: {
					uptime_ms: 42,
					reset_reason: "power_on",
					future_big: "T".repeat(20_000),
				},
			},
		};
		const serialized = JSON.stringify(frame);
		expect(serialized.length).toBeLessThan(WS_MAX_PAYLOAD_BYTES);
		device.sendRaw(serialized);

		const status = await waitStatus(
			"wshandshake",
			token,
			(result) =>
				result.connected === true && result.firmware_version === "0.4.0",
		);
		expect(status.limits).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		expect(status.telemetry).toEqual({
			uptime_ms: 42,
			reset_reason: "power_on",
		});
		expect(device.closed).toBe(false);

		const row = srv.db
			.query(
				`SELECT d.limits FROM devices d
				 JOIN projects p ON p.id = d.project_id
				 WHERE p.project_slug = ? AND d.device_slug = ?`,
			)
			.get("wshandshake", "dev") as { limits: string };
		expect(JSON.parse(row.limits)).toEqual({
			max_frame_bytes: 4608,
			max_command_payload_bytes: 4096,
		});
		const enc = new TextEncoder();
		expect(enc.encode(row.limits).length).toBeLessThanOrEqual(
			MAX_HANDSHAKE_LIMITS_BYTES,
		);
		expect(
			enc.encode(JSON.stringify(status.telemetry)).length,
		).toBeLessThanOrEqual(MAX_HANDSHAKE_TELEMETRY_BYTES);
		await Bun.sleep(100);
		await device.close();
	});
});
