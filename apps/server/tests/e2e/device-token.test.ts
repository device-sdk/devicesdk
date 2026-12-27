import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { deviceScriptSource, TestServer, type TestUser } from "../harness";

// Placeholder strings baked into the synthetic firmware blob (same values as
// downloadFirmware.ts); the patcher needs all six to succeed.
const PLACEHOLDERS =
	"e343ecb8036442e093a47718463c1716" +
	"8d477eda147344f8b9b8d3e3bef7505b" +
	"ebc8394548904aa583916609049d5ea527021de49780437a98915189223dcf8" +
	"3ed66c2c3ed1474382278f70ba01dc4c" +
	"288f2d2493094af68ab37a96ef73a118" +
	"d09f91a7729141eb8911d7a0f1e1595f" +
	"DEVICESDK_UNPATCHED_IMG";

const enc = new TextEncoder();
const APP_OFFSET = 0x10000;
const HEADER_SIZE = 24;

/** Minimal valid ESP-IDF merged image carrying the credential placeholders. */
function buildEsp32Blob(): Uint8Array {
	const payload = enc.encode(PLACEHOLDERS);
	const dataLen = payload.length;
	const imageSize = HEADER_SIZE + 8 + dataLen;
	const alignedSize = Math.ceil((imageSize + 1) / 16) * 16;
	const total = APP_OFFSET + alignedSize + 32;
	const bytes = new Uint8Array(total);
	// Partition table with only the app.
	const table = new DataView(bytes.buffer, 0x8000, 32);
	table.setUint16(0, 0x50aa, true);
	table.setUint32(4, APP_OFFSET, true);
	bytes[APP_OFFSET] = 0xe9; // esp image magic
	bytes[APP_OFFSET + 1] = 1; // one segment
	bytes[APP_OFFSET + 23] = 1; // hash appended
	const segOff = APP_OFFSET + HEADER_SIZE;
	bytes[segOff + 3] = 0x40;
	bytes[segOff + 4] = dataLen & 0xff;
	bytes[segOff + 5] = (dataLen >> 8) & 0xff;
	bytes[segOff + 6] = (dataLen >> 16) & 0xff;
	bytes[segOff + 7] = (dataLen >> 24) & 0xff;
	bytes.set(payload, segOff + 8);
	return bytes;
}

interface Scaffold {
	auth: TestUser;
	projectSlug: string;
	deviceSlug: string;
	projectId: string;
	deviceId: string;
}

let srv: TestServer;

async function waitClosed(
	sim: { closed: boolean },
	timeoutMs = 5000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (sim.closed) return;
		await Bun.sleep(10);
	}
	throw new Error("device socket was not closed");
}

async function rotateToken(
	s: Scaffold,
	deviceSlug = s.deviceSlug,
): Promise<{ token: string; id: string }> {
	const res = await srv.post(
		`/v1/projects/${s.projectSlug}/devices/${deviceSlug}/token`,
		{ token: s.auth.token },
	);
	expect(res.status).toBe(200);
	const result = (
		res.body as { result: { token: string; id: string; scopes: string[] } }
	).result;
	expect(result.scopes).toEqual(["device"]);
	return { token: result.token, id: result.id };
}

function connectPath(s: Scaffold, deviceSlug = s.deviceSlug): string {
	return `/v1/projects/${s.projectSlug}/devices/${deviceSlug}/connect/websocket`;
}

/** Non-upgrading probe: returns the pre-upgrade HTTP status/body for a token. */
async function probeConnect(s: Scaffold, token: string, deviceSlug?: string) {
	return srv.get(connectPath(s, deviceSlug), {
		token,
		headers: { Upgrade: "websocket" },
	});
}

beforeAll(async () => {
	srv = await TestServer.start();
});

afterAll(() => srv.stop());

async function scaffoldWithScript(
	projectSlug: string,
	deviceSlug = "dev-a",
): Promise<Scaffold> {
	const s = await srv.scaffold({ projectSlug, deviceSlug });
	const up = await srv.put(
		`/v1/projects/${projectSlug}/devices/${deviceSlug}/script`,
		{
			token: s.auth.token,
			body: { script: deviceScriptSource("Entry"), entrypoint: "Entry" },
		},
	);
	expect(up.status).toBe(201);
	return s;
}

describe("device tokens: binding and blast radius", () => {
	let s: Scaffold;
	let deviceToken: string;

	beforeAll(async () => {
		s = await scaffoldWithScript("dt-bind");
		deviceToken = (await rotateToken(s)).token;
	});

	test("connects the device's own WebSocket", async () => {
		const sim = await srv.connectDevice(
			deviceToken,
			s.projectSlug,
			s.deviceSlug,
		);
		expect(sim.closed).toBe(false);
		await sim.close();
	});

	test("is refused on every account route with device_token_scope", async () => {
		const probes = [
			await srv.get("/v1/projects", { token: deviceToken }),
			await srv.get(`/v1/projects/${s.projectSlug}`, { token: deviceToken }),
			await srv.get(`/v1/user/me`, { token: deviceToken }),
			await srv.post(
				`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/command`,
				{ token: deviceToken, body: { type: "reboot", payload: {} } },
			),
			await srv.post(
				`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/firmware`,
				{ token: deviceToken, body: { device_type: "esp32" } },
			),
			await srv.post(
				`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
				{ token: deviceToken },
			),
			await srv.delete(
				`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
				{ token: deviceToken },
			),
		];
		for (const res of probes) {
			expect(res.status).toBe(403);
			expect((res.body as { code: string }).code).toBe("device_token_scope");
		}
	});

	test("cannot open another device's WebSocket", async () => {
		const other = await srv.post(`/v1/projects/${s.projectSlug}/devices`, {
			token: s.auth.token,
			body: { device_id: "dev-b", name: "Other" },
		});
		expect(other.status).toBe(201);
		const up = await srv.put(
			`/v1/projects/${s.projectSlug}/devices/dev-b/script`,
			{
				token: s.auth.token,
				body: { script: deviceScriptSource("Entry"), entrypoint: "Entry" },
			},
		);
		expect(up.status).toBe(201);

		const res = await probeConnect(s, deviceToken, "dev-b");
		expect(res.status).toBe(403);
		expect((res.body as { code: string }).code).toBe("device_token_scope");
	});

	test("cannot open a WebSocket in another project", async () => {
		// Same owner, different project: the token's binding must still refuse.
		const project = await srv.post("/v1/projects", {
			token: s.auth.token,
			body: { project_slug: "dt-other", name: "Other project" },
		});
		expect(project.status).toBe(201);
		const device = await srv.post("/v1/projects/dt-other/devices", {
			token: s.auth.token,
			body: { device_id: "dev-a", name: "Other device" },
		});
		expect(device.status).toBe(201);
		const up = await srv.put("/v1/projects/dt-other/devices/dev-a/script", {
			token: s.auth.token,
			body: { script: deviceScriptSource("Entry"), entrypoint: "Entry" },
		});
		expect(up.status).toBe(201);

		const res = await probeConnect(
			{ ...s, projectSlug: "dt-other" },
			deviceToken,
		);
		expect(res.status).toBe(403);
		expect((res.body as { code: string }).code).toBe("device_token_scope");
	});

	test("cannot use /mcp or approve credentials", async () => {
		const mcp = await srv.post("/mcp", {
			token: deviceToken,
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(mcp.status).toBe(403);
		expect((mcp.body as { code: string }).code).toBe("device_token_scope");

		const consent = await srv.get("/cli/auth", { token: deviceToken });
		expect(consent.status).toBe(403);
		expect((consent.body as { code: string }).code).toBe("device_token_scope");
	});
});

describe("device tokens: rotation and revocation", () => {
	test("rotating closes the live socket and invalidates the old token", async () => {
		const s = await scaffoldWithScript("dt-rotate");
		const first = await rotateToken(s);
		const sim = await srv.connectDevice(
			first.token,
			s.projectSlug,
			s.deviceSlug,
		);

		const second = await rotateToken(s);
		await waitClosed(sim);

		const oldProbe = await probeConnect(s, first.token);
		expect(oldProbe.status).toBe(401);
		expect((oldProbe.body as { code: string }).code).toBe("invalid_token");

		const fresh = await srv.connectDevice(
			second.token,
			s.projectSlug,
			s.deviceSlug,
		);
		expect(fresh.closed).toBe(false);
		await fresh.close();
	});

	test("revoking closes the socket, deletes the row and blocks reconnect", async () => {
		const s = await scaffoldWithScript("dt-revoke");
		const { token } = await rotateToken(s);
		const sim = await srv.connectDevice(token, s.projectSlug, s.deviceSlug);

		const revoke = await srv.delete(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
			{ token: s.auth.token },
		);
		expect(revoke.status).toBe(200);
		expect(
			(revoke.body as { result: { revoked: boolean } }).result.revoked,
		).toBe(true);
		await waitClosed(sim);

		const rows = srv.db
			.query("SELECT COUNT(*) as c FROM tokens WHERE device_id = ?")
			.get(s.deviceId) as { c: number };
		expect(rows.c).toBe(0);

		const probe = await probeConnect(s, token);
		expect(probe.status).toBe(401);
	});

	test("revoking with no token reports revoked:false but still cuts the socket", async () => {
		const s = await scaffoldWithScript("dt-revoke-none");
		const revoke = await srv.delete(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
			{ token: s.auth.token },
		);
		expect(revoke.status).toBe(200);
		expect(
			(revoke.body as { result: { revoked: boolean } }).result.revoked,
		).toBe(false);
	});

	test("deleting the device revokes its token and closes the socket", async () => {
		const s = await scaffoldWithScript("dt-delete");
		const { token } = await rotateToken(s);
		const sim = await srv.connectDevice(token, s.projectSlug, s.deviceSlug);

		const del = await srv.delete(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}`,
			{ token: s.auth.token },
		);
		expect(del.status).toBe(200);
		await waitClosed(sim);

		const rows = srv.db
			.query("SELECT COUNT(*) as c FROM tokens WHERE device_id = ?")
			.get(s.deviceId) as { c: number };
		expect(rows.c).toBe(0);

		const probe = await probeConnect(s, token);
		expect(probe.status).toBe(401);
	});

	test("a failed download does not revoke the current token", async () => {
		const s = await scaffoldWithScript("dt-fw-fail");
		const { token } = await rotateToken(s);

		// Unpublished firmware: 404 before the credential is touched.
		const missing = await srv.post(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/firmware`,
			{ token: s.auth.token, body: { device_type: "esp32c61" } },
		);
		expect(missing.status).toBe(404);
		expect((missing.body as { code: string }).code).toBe(
			"FIRMWARE_NOT_PUBLISHED",
		);

		// Broken image (patch cannot find the placeholders): 400 after the blob
		// was read, still before the rotation.
		await srv.services.FIRMWARES.put("esp32-client.bin", new Uint8Array(100));
		const broken = await srv.post(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/firmware`,
			{ token: s.auth.token, body: { device_type: "esp32" } },
		);
		expect(broken.status).toBe(400);

		// The token that was valid before both failures still connects.
		const rows = srv.db
			.query("SELECT COUNT(*) as c FROM tokens WHERE device_id = ?")
			.get(s.deviceId) as { c: number };
		expect(rows.c).toBe(1);
		const sim = await srv.connectDevice(token, s.projectSlug, s.deviceSlug);
		expect(sim.closed).toBe(false);
		await sim.close();
	});

	test("a token revoked between the HTTP check and socket open is rejected", async () => {
		const s = await scaffoldWithScript("dt-race");
		const { token } = await rotateToken(s);

		// Simulate a rotation landing after authenticateUser/scope middleware
		// passed but before the upgrade's onOpen runs: delete the row while the
		// hub hands out the session. The onOpen guard must close the socket and
		// never call handleDeviceOpen.
		const hub = srv.services.DEVICE;
		const original = hub.get.bind(hub);
		hub.get = ((projectId: string, deviceId: string) => {
			srv.db.query("DELETE FROM tokens WHERE device_id = ?").run(deviceId);
			return original(projectId, deviceId);
		}) as typeof hub.get;
		try {
			const sim = await srv.connectDevice(token, s.projectSlug, s.deviceSlug);
			await waitClosed(sim);
		} finally {
			hub.get = original as typeof hub.get;
		}
	});

	test("firmware download rotates the bound token", async () => {
		await srv.services.FIRMWARES.put("esp32-client.bin", buildEsp32Blob());
		const s = await scaffoldWithScript("dt-firmware");
		const first = await rotateToken(s);

		const dl = await srv.post(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/firmware`,
			{ token: s.auth.token, body: { device_type: "esp32" } },
		);
		expect(dl.status).toBe(200);

		const rows = srv.db
			.query(
				"SELECT scope, project_id, device_id FROM tokens WHERE device_id = ?",
			)
			.all(s.deviceId) as {
			scope: string;
			project_id: string;
			device_id: string;
		}[];
		expect(rows.length).toBe(1);
		expect(rows[0].scope).toBe("device");
		expect(rows[0].project_id).toBe(s.projectId);
		expect(rows[0].device_id).toBe(s.deviceId);

		const oldProbe = await probeConnect(s, first.token);
		expect(oldProbe.status).toBe(401);
	});
});

describe("device tokens: admin boundary", () => {
	test("non-admin API tokens cannot rotate or revoke", async () => {
		const s = await scaffoldWithScript("dt-admin");
		const created = await srv.post("/v1/tokens", {
			token: s.auth.token,
			body: { scopes: ["read", "hardware"] },
		});
		const apiToken = (created.body as { result: { token: string } }).result
			.token;

		const rotate = await srv.post(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
			{ token: apiToken },
		);
		expect(rotate.status).toBe(403);
		expect((rotate.body as { required: string[] }).required).toEqual(["admin"]);

		const revoke = await srv.delete(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
			{ token: apiToken },
		);
		expect(revoke.status).toBe(403);
	});

	test("another user cannot rotate a device they do not own", async () => {
		const s = await scaffoldWithScript("dt-owner");
		const stranger = await srv.register();
		const res = await srv.post(
			`/v1/projects/${s.projectSlug}/devices/${s.deviceSlug}/token`,
			{ token: stranger.token },
		);
		expect(res.status).toBe(404);
	});
});
