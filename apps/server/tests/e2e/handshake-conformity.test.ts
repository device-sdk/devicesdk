import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseDeviceHandshake } from "@devicesdk/core";
import { HANDSHAKE_FIXTURES } from "../../../../packages/core/tests/handshake-fixtures";
import { type DeviceSim, deviceScriptSource, TestServer } from "../harness";

/**
 * Runs the shared handshake conformance table through the real server
 * WebSocket handshake (HTTP auth + device socket), not just the parser
 * function. Every accepted fixture must persist and expose the same matrix;
 * every rejected fixture must close with 4400 and the exact core message.
 */

const PROJECT_SLUG = "handshake-conformity";
const SCRIPT = deviceScriptSource("Entry");

let srv: TestServer;
let token: string;

async function waitClosed(device: DeviceSim, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!device.closed && Date.now() < deadline) await Bun.sleep(10);
	expect(device.closed).toBe(true);
}

async function prepareDevice(index: number): Promise<string> {
	const deviceSlug = `d${index}`;
	const created = await srv.post(`/v1/projects/${PROJECT_SLUG}/devices`, {
		token,
		body: { device_id: deviceSlug, name: `Case ${index}` },
	});
	expect(created.status).toBe(201);
	const deployed = await srv.put(
		`/v1/projects/${PROJECT_SLUG}/devices/${deviceSlug}/script`,
		{ token, body: { script: SCRIPT, entrypoint: "Entry" } },
	);
	expect(deployed.status).toBe(201);
	return deviceSlug;
}

interface StatusResult {
	connected: boolean;
	protocol: number | null;
	firmware_version: string | null;
	capabilities: string[];
}

beforeAll(async () => {
	srv = await TestServer.start();
	const auth = await srv.register();
	token = auth.token;
	const project = await srv.post("/v1/projects", {
		token,
		body: { project_slug: PROJECT_SLUG },
	});
	expect(project.status).toBe(201);
});

afterAll(async () => {
	await srv.stop();
});

describe("device handshake conformance (server WS/HTTP)", () => {
	test.each(
		HANDSHAKE_FIXTURES.map(
			(fixture, index) => [fixture.name, fixture, index] as const,
		),
	)("%s", async (_name, fixture, index) => {
		const core = parseDeviceHandshake(fixture.payload);
		expect(core.ok).toBe(fixture.expected === true);
		if (!core.ok) expect(core.code).toBe(fixture.expected);

		const deviceSlug = await prepareDevice(index);
		const device = await srv.connectDevice(token, PROJECT_SLUG, deviceSlug);
		device.send({ type: "device_connected", payload: fixture.payload });

		if (fixture.expected === true) {
			if (!core.ok) throw new Error("expected core acceptance");

			const deadline = Date.now() + 3000;
			let status: StatusResult | null = null;
			while (Date.now() < deadline) {
				const res = await srv.get(
					`/v1/projects/${PROJECT_SLUG}/devices/${deviceSlug}/status`,
					{ token },
				);
				if (res.status === 200) {
					const result = (res.body as { result: StatusResult }).result;
					if (
						result.connected &&
						result.protocol === core.matrix.protocol &&
						result.firmware_version === core.matrix.firmwareVersion
					) {
						status = result;
						break;
					}
				}
				await Bun.sleep(20);
			}

			expect(status).not.toBeNull();
			expect(status?.connected).toBe(true);
			expect(status?.protocol).toBe(core.matrix.protocol);
			expect(status?.capabilities).toEqual(core.matrix.capabilities);
			expect(device.closed).toBe(false);
			await device.close();
			return;
		}

		if (core.ok) throw new Error("expected core rejection");
		await waitClosed(device);
		expect(device.closeCode).toBe(4400);
		expect(device.closeReason).toBe(core.message.slice(0, 120));

		const deadline = Date.now() + 2000;
		let connected: boolean | null = null;
		while (Date.now() < deadline) {
			const res = await srv.get(
				`/v1/projects/${PROJECT_SLUG}/devices/${deviceSlug}/status`,
				{ token },
			);
			if (res.status === 200) {
				connected = (res.body as { result: StatusResult }).result.connected;
				if (!connected) break;
			}
			await Bun.sleep(20);
		}
		expect(connected).toBe(false);

		const command = await srv.post(
			`/v1/projects/${PROJECT_SLUG}/devices/${deviceSlug}/command`,
			{ token, body: { type: "get_temperature", payload: {} } },
		);
		expect(command.status).toBe(503);
		expect(command.body).toMatchObject({
			error: core.message,
			code: "firmware_too_old",
		});
	});
});
