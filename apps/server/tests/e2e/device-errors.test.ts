import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer } from "../harness";

// Plans/016 F3.6: user-code failures must be observable without the server
// journal - a device_logs error line plus `last_error` on the device row,
// exposed by GET /status and the watcher status event.

const BROKEN_IMPORT_SCRIPT = `
throw new Error("import-explosion");
export class Broken {}
`;

const HANGING_CONNECT_SCRIPT = `
export class Hanging {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log("hang-connected");
		await new Promise(() => {});
	}
	async onDeviceDisconnect() { console.log("hang-disconnected"); }
}
`;

const BOOM_SCRIPT = `
export class Boom {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log("boom connected"); }
	async onDeviceDisconnect() {}
	async onMessage(message) {
		if (message.type === "explode") throw new Error("handler-explosion");
	}
}
`;

let srv: TestServer;

beforeAll(async () => {
	srv = await TestServer.start();
});
afterAll(() => srv.stop());

interface StatusBody {
	result: {
		connected: boolean;
		last_error: {
			message: string;
			kind: string;
			at: number;
		} | null;
	};
}

async function deploy(
	token: string,
	projectSlug: string,
	script: string,
	entrypoint: string,
): Promise<void> {
	const res = await srv.put(`/v1/projects/${projectSlug}/devices/dev/script`, {
		token,
		body: { script, entrypoint },
	});
	if (res.status !== 201) throw new Error(`deploy failed: ${res.text}`);
}

/** UUID of the scaffolded device (device_logs.device_id is the UUID). */
function deviceUuid(projectSlug: string): string {
	const row = srv.db
		.query(
			`SELECT d.id AS id FROM devices d JOIN projects p ON p.id = d.project_id
			 WHERE p.project_slug = ?1 AND d.device_slug = 'dev'`,
		)
		.get(projectSlug) as { id: string } | null;
	if (!row) throw new Error(`device not found for project ${projectSlug}`);
	return row.id;
}

async function waitForLogged(
	watcher: Awaited<ReturnType<TestServer["connectWatcher"]>>,
	text: string,
) {
	return watcher.waitFor(
		(event) =>
			event.event === "log" && JSON.stringify(event.data).includes(text),
	);
}

describe("observable script errors", () => {
	test("a bundle import failure is logged as kind load and stored as last_error", async () => {
		const { auth, projectSlug } = await srv.scaffold({
			projectSlug: "errload",
		});
		await deploy(auth.token, projectSlug, BROKEN_IMPORT_SCRIPT, "Broken");

		const watcher = await srv.connectWatcher(auth.token, projectSlug, "dev");
		const device = await srv.connectDevice(auth.token, projectSlug, "dev");
		device.sendConnected();

		const logged = await waitForLogged(watcher, "import-explosion");
		const logData = logged.data as { level: string; message: string };
		expect(logData.level).toBe("error");
		expect(logData.message).toContain("[load]");
		expect(logData.message).not.toContain("/srv");

		// The watcher status frame carries the new lastError without a reconnect.
		const statusEvent = await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { lastError?: { kind?: string } }).lastError?.kind ===
					"load",
		);
		expect(
			(statusEvent.data as { lastError: { message: string } }).lastError
				.message,
		).toContain("import-explosion");

		const status = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/status`,
			{ token: auth.token },
		);
		const body = status.body as StatusBody;
		expect(body.result.last_error).toMatchObject({ kind: "load" });
		expect(body.result.last_error?.message).toContain("import-explosion");
		expect(body.result.last_error?.message).not.toContain("/srv");
		expect(body.result.last_error?.at).toBeGreaterThan(0);

		// Persisted in device_logs, not just on the row.
		const rows = srv.db
			.query("SELECT level, message FROM device_logs WHERE device_id = ?1")
			.all(deviceUuid(projectSlug)) as { level: string; message: string }[];
		expect(
			rows.some(
				(row) => row.level === "error" && row.message.includes("[load]"),
			),
		).toBe(true);

		watcher.close();
		await device.close();
	});

	test("REST commands, reboot and KV work when the script failed to load", async () => {
		const scaffold = await srv.scaffold({ projectSlug: "errfallback" });
		const token = scaffold.auth.token;
		await deploy(token, "errfallback", BROKEN_IMPORT_SCRIPT, "Broken");
		const watcher = await srv.connectWatcher(token, "errfallback", "dev");
		const device = await srv.connectDevice(token, "errfallback", "dev");
		device.sendConnected();
		await waitForLogged(watcher, "import-explosion");

		const commands: Array<Record<string, unknown>> = [];
		let stopped = false;
		void (async () => {
			while (!stopped && !device.closed) {
				try {
					const command = await device.nextCommand(5_000);
					commands.push(command);
					device.respond(String(command.id), "command_ack", {});
				} catch {
					return;
				}
			}
		})();

		const res = await srv.post("/v1/projects/errfallback/devices/dev/command", {
			token,
			body: { type: "get_pin_state", payload: { pin: 1, mode: "digital" } },
		});
		expect(res.status).toBe(200);
		expect(commands[0].type).toBe("get_pin_state");

		// KV is independent of the script engine.
		const session = srv.services.DEVICE.get(
			scaffold.projectId,
			scaffold.deviceId,
		);
		await session.kvPut("fallback", { a: 1 });
		await expect(session.kvGet("fallback")).resolves.toEqual({ a: 1 });
		await expect(session.kvDelete("fallback")).resolves.toBe(true);
		await expect(session.kvDelete("__internal:x")).resolves.toBe(false);

		// A corrected deploy reboots the device even though no engine loaded.
		const fixed = `
export class Fixed {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log("fixed-connected"); }
}
`;
		const upload = await srv.put(
			"/v1/projects/errfallback/devices/dev/script",
			{ token, body: { script: fixed, entrypoint: "Fixed" } },
		);
		expect(upload.status).toBe(201);
		const rebootDeadline = Date.now() + 5_000;
		while (
			Date.now() < rebootDeadline &&
			!commands.some((command) => command.type === "reboot")
		) {
			await Bun.sleep(25);
		}
		expect(commands.some((command) => command.type === "reboot")).toBe(true);
		stopped = true;
		await device.close();

		// A real reboot reconnects with the new version id; the same socket
		// would keep the old meta.
		const fixedDevice = await srv.connectDevice(token, "errfallback", "dev");
		fixedDevice.sendConnected();
		await waitForLogged(watcher, "fixed-connected");
		await fixedDevice.close();
	});

	test("a blocked onDeviceConnect does not hang REST commands or deploy reboot", async () => {
		const scaffold = await srv.scaffold({ projectSlug: "errhang" });
		const token = scaffold.auth.token;
		await deploy(token, "errhang", HANGING_CONNECT_SCRIPT, "Hanging");
		const watcher = await srv.connectWatcher(token, "errhang", "dev");
		const device = await srv.connectDevice(token, "errhang", "dev");
		const stopAck = device.startAutoAck();
		device.sendConnected();
		await waitForLogged(watcher, "hang-connected");
		// A second handshake is collapsed while the connect is in flight.
		device.sendConnected();

		const startedAt = Date.now();
		const res = await srv.post("/v1/projects/errhang/devices/dev/command", {
			token,
			body: { type: "get_pin_state", payload: { pin: 1, mode: "digital" } },
		});
		expect(res.status).toBe(200);
		expect(Date.now() - startedAt).toBeLessThan(7_000);

		const deviceId = scaffold.deviceId;
		const hangLogs = srv.db
			.query(
				"SELECT message FROM device_logs WHERE device_id = ?1 AND message LIKE '%hang-connected%'",
			)
			.all(deviceId) as { message: string }[];
		expect(hangLogs).toHaveLength(1);
		const warnings = srv.db
			.query(
				"SELECT message FROM device_logs WHERE device_id = ?1 AND level = 'warn'",
			)
			.all(deviceId) as { message: string }[];
		expect(
			warnings.some((row) =>
				row.message.includes("device connect handler exceeded 5 s"),
			),
		).toBe(true);
		const loadErrors = srv.db
			.query(
				"SELECT message FROM device_logs WHERE device_id = ?1 AND level = 'error'",
			)
			.all(deviceId) as { message: string }[];
		expect(
			loadErrors.some(
				(row) =>
					row.message.includes("already connected") ||
					row.message.includes("Failed to start device engine"),
			),
		).toBe(false);

		// Deploying a fixed script must still reboot the device: the deploy
		// path cannot wait forever on the hung onDeviceConnect.
		const fixed = `
export class Fixed {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log("hang-fixed"); }
}
`;
		const uploadStart = Date.now();
		const upload = await srv.put("/v1/projects/errhang/devices/dev/script", {
			token,
			body: { script: fixed, entrypoint: "Fixed" },
		});
		expect(upload.status).toBe(201);
		expect(Date.now() - uploadStart).toBeLessThan(10_000);
		expect(
			(upload.body as { result: { device_rebooted: boolean } }).result
				.device_rebooted,
		).toBe(true);
		stopAck();
		await device.close();
	}, 15_000);

	test("a throwing onMessage handler is logged, updates status and is rate limited", async () => {
		const { auth, projectSlug } = await srv.scaffold({
			projectSlug: "errhandler",
		});
		await deploy(auth.token, projectSlug, BOOM_SCRIPT, "Boom");

		const watcher = await srv.connectWatcher(auth.token, projectSlug, "dev");
		const device = await srv.connectDevice(auth.token, projectSlug, "dev");
		device.sendConnected();
		await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { connected: boolean }).connected,
		);

		device.send({ type: "explode", payload: {} });
		const logged = await waitForLogged(watcher, "handler-explosion");
		expect((logged.data as { level: string }).level).toBe("error");
		expect((logged.data as { message: string }).message).toContain(
			"[onMessage]",
		);

		const status = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/status`,
			{ token: auth.token },
		);
		expect((status.body as StatusBody).result.last_error).toMatchObject({
			kind: "onMessage",
		});

		// Flood: the per-device limit (10 lines/s) keeps device_logs bounded.
		for (let i = 0; i < 15; i++) {
			device.send({ type: "explode", payload: {} });
		}
		await Bun.sleep(400);
		const rows = srv.db
			.query(
				"SELECT COUNT(*) AS n FROM device_logs WHERE device_id = ?1 AND message LIKE '%handler-explosion%'",
			)
			.get(deviceUuid(projectSlug)) as { n: number };
		expect(rows.n).toBeLessThanOrEqual(10);

		watcher.close();
		await device.close();
	});
	test("a new deploy and a successful handshake clear last_error", async () => {
		const { auth, projectSlug } = await srv.scaffold({
			projectSlug: "errclear",
		});
		await deploy(auth.token, projectSlug, BOOM_SCRIPT, "Boom");

		const watcher = await srv.connectWatcher(auth.token, projectSlug, "dev");
		const device = await srv.connectDevice(auth.token, projectSlug, "dev");
		device.sendConnected();
		await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { connected: boolean }).connected,
		);
		device.send({ type: "explode", payload: {} });
		await waitForLogged(watcher, "handler-explosion");
		expect(
			(
				await srv.get(`/v1/projects/${projectSlug}/devices/dev/status`, {
					token: auth.token,
				})
			).body.result.last_error,
		).not.toBeNull();

		// A new deploy replaces the failing script: last_error is cleared.
		await deploy(auth.token, projectSlug, BOOM_SCRIPT, "Boom");
		expect(
			(
				await srv.get(`/v1/projects/${projectSlug}/devices/dev/status`, {
					token: auth.token,
				})
			).body.result.last_error,
		).toBeNull();

		// The next successful handshake after an error also clears it.
		device.send({ type: "explode", payload: {} });
		await Bun.sleep(150);
		const reconnect = await srv.connectDevice(auth.token, projectSlug, "dev");
		reconnect.sendConnected();
		const deadline = Date.now() + 3000;
		let lastError: unknown = "not-cleared";
		while (Date.now() < deadline) {
			const status = await srv.get(
				`/v1/projects/${projectSlug}/devices/dev/status`,
				{ token: auth.token },
			);
			lastError = status.body.result.last_error;
			if (lastError === null) break;
			await Bun.sleep(25);
		}
		expect(lastError).toBeNull();

		watcher.close();
		await device.close();
		await reconnect.close();
	});

	test("the suppression summary appears even after the flood stops", async () => {
		const { auth, projectSlug } = await srv.scaffold({
			projectSlug: "errsuppress",
		});
		await deploy(auth.token, projectSlug, BOOM_SCRIPT, "Boom");
		const watcher = await srv.connectWatcher(auth.token, projectSlug, "dev");
		const device = await srv.connectDevice(auth.token, projectSlug, "dev");
		device.sendConnected();
		await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { connected: boolean }).connected,
		);
		for (let i = 0; i < 15; i++) {
			device.send({ type: "explode", payload: {} });
		}
		const summary = await watcher.waitFor(
			(event) =>
				event.event === "log" &&
				JSON.stringify(event.data).includes("suppressed"),
			6000,
		);
		expect(JSON.stringify(summary.data)).toContain("script error(s)");

		watcher.close();
		await device.close();
	});
});
