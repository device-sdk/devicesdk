import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ApiResponse, type DeviceSim, TestServer } from "../harness";

// A script that drives a wide slice of the DEVICE sender surface from onMessage,
// so the device simulator can trigger each path by sending a typed frame.
const RIG_SCRIPT = `
export class Rig {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log("connected"); }
	async onDeviceDisconnect() { console.log("disconnected"); }
	async onMessage(message) {
		const D = this.env.DEVICE;
		try {
			switch (message.type) {
				case "do_gpio": await D.setGpioState(5, "high"); break;
				case "do_pwm": await D.setPwmState(2, 1000, 0.5); break;
				case "do_temp": { const r = await D.getTemperature(); console.log("temp"); break; }
				case "do_pin": await D.getPinState(4, "digital"); break;
				case "do_i2c":
					await D.i2cScan(0);
					await D.i2cWrite(0, "0x3c", ["0xAE"]);
					await D.i2cRead(0, "0x3c", 2, "0xD0");
					break;
				case "do_spi":
					await D.spiConfigure(0, 2, 3, 4, 5, 1000000, 0);
					await D.spiTransfer(0, ["0x01"]);
					await D.spiWrite(0, ["0x02"]);
					await D.spiRead(0, 2);
					break;
				case "do_uart":
					await D.uartConfigure(0, 1, 2, 115200, 8, 1, "none");
					await D.uartWrite(0, ["0x41"]);
					await D.uartRead(0, 4, 100);
					break;
				case "do_ws2812":
					await D.pioWs2812Configure(6, 3);
					await D.pioWs2812Update([[255,0,0],[0,255,0],[0,0,255]]);
					break;
				case "do_watchdog":
					await D.watchdogConfigure(5000, true);
					await D.watchdogFeed();
					break;
				case "do_misc":
					await D.reboot();
					await D.configureGpioInputMonitoring(7, true, "up");
					break;
				case "do_kv": {
					await D.kv.put("k1", { a: 1 });
					const v = await D.kv.get("k1");
					console.log("kv", JSON.stringify(v));
					const del = await D.kv.delete("k1");
					console.log("kvdel", del);
					break;
				}
				case "do_kv_reserved":
					await D.kv.put("__internal:x", 1);
					break;
				case "do_emit": await D.emitState("custom1", 42); break;
				case "do_log": await D.persistLog("warn", "hello-warn"); break;
				case "do_bad_gpio": await D.setGpioState(999, "high"); break;
				case "do_bad_state": await D.setGpioState(5, "sideways"); break;
				case "do_vars": {
					const v = await this.env.VARS.get("FOO");
					const all = await this.env.VARS.getAll();
					console.log("var", v, JSON.stringify(all));
					break;
				}
			}
		} catch (e) {
			console.error("handler error", String(e && e.message));
		}
	}
}
`;

let srv: TestServer;
/** Asserts that the server did not push a command frame to the device. */
async function expectNoCommand(device: DeviceSim): Promise<void> {
	try {
		await device.nextCommand(300);
		throw new Error("expected no command frame");
	} catch (error) {
		expect((error as Error).message).toContain("timed out");
	}
}

beforeAll(async () => {
	srv = await TestServer.start({ USAGE_TICK_MS: "1000" });
});
afterAll(() => srv.stop());

async function setupRig(slug: string) {
	const auth = await srv.register({
		email: `${slug}-${crypto.randomUUID()}@example.com`,
	});
	await srv.post("/v1/projects", {
		token: auth.token,
		body: { project_slug: slug },
	});
	await srv.post(`/v1/projects/${slug}/devices`, {
		token: auth.token,
		body: { device_id: "dev" },
	});
	await srv.put(`/v1/projects/${slug}/devices/dev/script`, {
		token: auth.token,
		body: { script: RIG_SCRIPT, entrypoint: "Rig" },
	});
	return auth.token;
}

describe("device session runtime", () => {
	test("exercises the DEVICE sender surface, kv, emit, logs, vars", async () => {
		const token = await setupRig("rig");
		// env var the script reads via VARS
		await srv.put("/v1/projects/rig/env", {
			token,
			body: { vars: { FOO: "bar" } },
		});

		const watcher = await srv.connectWatcher(token, "rig", "dev", {
			backfillLimit: 50,
		});
		const device = await srv.connectDevice(token, "rig", "dev");
		const stopAck = device.startAutoAck();
		device.sendConnected();

		await watcher.waitFor(
			(e) =>
				e.event === "status" && (e.data as { connected: boolean }).connected,
		);

		const triggers = [
			"do_gpio",
			"do_pwm",
			"do_temp",
			"do_pin",
			"do_i2c",
			"do_spi",
			"do_uart",
			"do_ws2812",
			"do_watchdog",
			"do_misc",
			"do_kv",
			"do_kv_reserved",
			"do_emit",
			"do_log",
			"do_bad_gpio",
			"do_bad_state",
			"do_vars",
		];
		for (const type of triggers) device.send({ type, payload: {} });

		// emitState fans a structured `state` event to watchers
		const stateEvt = await watcher.waitFor(
			(e) =>
				e.event === "state" &&
				(e.data as { entity_id: string }).entity_id === "custom1",
		);
		expect((stateEvt.data as { value: number }).value).toBe(42);
		expect((stateEvt.data as { source: string }).source).toBe("user");

		// persistLog from user code reaches watchers as a log event
		const logEvt = await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				(e.data as { message: string }).message === "hello-warn" &&
				(e.data as { level: string }).level === "warn",
		);
		expect(logEvt).toBeTruthy();

		// console.* capture: the kv handler logs the round-tripped value
		await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				typeof (e.data as { message: string }).message === "string" &&
				(e.data as { message: string }).message.includes("kvdel"),
		);

		stopAck();
		watcher.close();
		await device.close();
	});

	test("secret env vars reach the device runtime with the real value", async () => {
		const auth = await srv.register({
			email: `secret-vars-${crypto.randomUUID()}@example.com`,
		});
		await srv.post("/v1/projects", {
			token: auth.token,
			body: { project_slug: "secretvars" },
		});
		await srv.post("/v1/projects/secretvars/devices", {
			token: auth.token,
			body: { device_id: "dev" },
		});
		const secret = "runtime-secret-value-55d1";
		await srv.put("/v1/projects/secretvars/devices/dev/script", {
			token: auth.token,
			body: {
				entrypoint: "VarsRig",
				script: `
export class VarsRig {
	constructor(ctx, env) { this.env = env; }
	async onMessage() {
		const one = await this.env.VARS.get("DEVICE_SECRET");
		const all = await this.env.VARS.getAll();
		console.log("secret-check", one === ${JSON.stringify(secret)}, all.DEVICE_SECRET === ${JSON.stringify(secret)});
	}
}`,
			},
		});
		await srv.put("/v1/projects/secretvars/env", {
			token: auth.token,
			body: { vars: { DEVICE_SECRET: secret }, secret: true },
		});

		const watcher = await srv.connectWatcher(auth.token, "secretvars", "dev", {
			backfillLimit: 20,
		});
		const device = await srv.connectDevice(auth.token, "secretvars", "dev");
		device.startAutoAck();
		device.sendConnected();
		await watcher.waitFor(
			(e) =>
				e.event === "status" && (e.data as { connected: boolean }).connected,
		);
		device.send({ type: "check", payload: {} });
		const log = await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				typeof (e.data as { message: string }).message === "string" &&
				(e.data as { message: string }).message.includes("secret-check"),
		);
		const message = (log.data as { message: string }).message;
		expect(message).toContain('"secret-check",true,true');
		expect(message).not.toContain(secret);
		const logged = srv.db.query("SELECT message FROM device_logs").all() as {
			message: string;
		}[];
		expect(logged.some((row) => row.message.includes(secret))).toBe(false);
		watcher.close();
		await device.close();
	});

	test("capabilities handshake persists the matrix and reaches status + watchers", async () => {
		const token = await setupRig("fwhandshake");

		// Fresh-restart window: the device is connected but its handshake has
		// not been processed yet, so the session only knows the persisted row.
		srv.db
			.query(
				"UPDATE devices SET firmware_version = ?, device_type = ? WHERE device_slug = ?",
			)
			.run("0.3.2", "esp32c3", "dev");
		const preHandshake = await srv.connectDevice(token, "fwhandshake", "dev");
		let preHandshakeStatus: ApiResponse<{
			result: {
				connected: boolean;
				firmware_version: string | null;
				device_type: string | null;
				protocol: number | null;
				capabilities: string[];
			};
		}>;
		const deadline = Date.now() + 5000;
		do {
			preHandshakeStatus = await srv.get(
				"/v1/projects/fwhandshake/devices/dev/status",
				{ token },
			);
			if (preHandshakeStatus.body.result.connected) break;
			await Bun.sleep(50);
		} while (Date.now() < deadline);
		expect(preHandshakeStatus.body.result).toMatchObject({
			connected: true,
			firmware_version: "0.3.2",
			device_type: "esp32c3",
			protocol: null,
			capabilities: [],
		});
		await preHandshake.close();

		const watcher = await srv.connectWatcher(token, "fwhandshake", "dev");
		const device = await srv.connectDevice(token, "fwhandshake", "dev");
		device.sendConnected({
			firmwareVersion: "0.4.0",
			deviceType: "esp32c61",
			capabilities: ["reboot", "set_gpio_state", "get_pin_state"],
		});

		const handshakeStatus = await watcher.waitFor(
			(e) =>
				e.event === "status" &&
				(e.data as { firmwareVersion?: string }).firmwareVersion === "0.4.0",
		);
		expect(handshakeStatus.data).toMatchObject({
			connected: true,
			firmwareVersion: "0.4.0",
			deviceType: "esp32c61",
			protocol: 1,
			capabilities: ["reboot", "set_gpio_state", "get_pin_state"],
			limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
		});

		const status = await srv.get(
			"/v1/projects/fwhandshake/devices/dev/status",
			{ token },
		);
		expect(status.body.result).toMatchObject({
			connected: true,
			firmware_version: "0.4.0",
			device_type: "esp32c61",
			protocol: 1,
			capabilities: ["reboot", "set_gpio_state", "get_pin_state"],
			limits: { max_frame_bytes: 4608, max_command_payload_bytes: 4096 },
		});

		// The matrix survives the live session: the persisted row is updated.
		const row = srv.db
			.query("SELECT protocol, capabilities FROM devices WHERE device_slug = ?")
			.get("dev") as { protocol: number; capabilities: string };
		expect(row.protocol).toBe(1);
		expect(JSON.parse(row.capabilities)).toContain("set_gpio_state");

		watcher.close();
		await device.close();
	});

	test("legacy firmware without protocol/capabilities is rejected and told to reflash", async () => {
		const token = await setupRig("fwold");
		const watcher = await srv.connectWatcher(token, "fwold", "dev");
		const device = await srv.connectDevice(token, "fwold", "dev");
		device.sendLegacyConnected();

		// The server closes with the firmware-too-old code...
		const closed = await (async () => {
			const deadline = Date.now() + 5000;
			while (!device.closed && Date.now() < deadline) await Bun.sleep(25);
			return device.closed;
		})();
		expect(closed).toBe(true);
		expect(device.closeCode).toBe(4400);
		expect(device.closeReason).toContain("firmware too old");

		// ...records an actionable line in the device log...
		const logged = await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				JSON.stringify(e.data).includes("firmware too old"),
		);
		expect(JSON.stringify(logged.data)).toContain("reflash");

		// ...and does not treat the device as connected.
		const status = await srv.get("/v1/projects/fwold/devices/dev/status", {
			token,
		});
		expect((status.body.result as { connected: boolean }).connected).toBe(
			false,
		);
		watcher.close();
	});

	test("commands fail clearly while the capabilities handshake is missing", async () => {
		const token = await setupRig("fwnohello");
		const device = await srv.connectDevice(token, "fwnohello", "dev");
		// Socket open, but no device_connected yet: the server has no matrix.
		await Bun.sleep(100);
		const res = await srv.post("/v1/projects/fwnohello/devices/dev/command", {
			token,
			body: { type: "get_temperature", payload: {} },
		});
		expect(res.status).toBe(503);
		expect((res.body as { code?: string }).code).toBe("handshake_incomplete");
		expect((res.body as { error: string }).error).toContain("handshake");
		await expectNoCommand(device);
		await device.close();
	});

	test("firmware-too-old log lines are throttled to one per minute per device", async () => {
		const token = await setupRig("fwthrottle");
		const first = await srv.connectDevice(token, "fwthrottle", "dev");
		first.sendLegacyConnected();
		const deadline = Date.now() + 5000;
		while (!first.closed && Date.now() < deadline) await Bun.sleep(25);
		expect(first.closed).toBe(true);

		// Immediate reconnect with the same old firmware: rejected again, but
		// the device log must not gain a second line inside the throttle window.
		const second = await srv.connectDevice(token, "fwthrottle", "dev");
		second.sendLegacyConnected();
		const deadline2 = Date.now() + 5000;
		while (!second.closed && Date.now() < deadline2) await Bun.sleep(25);
		expect(second.closed).toBe(true);

		const count = srv.db
			.query(
				`SELECT COUNT(*) AS n FROM device_logs l
				 JOIN devices d ON d.id = l.device_id
				 JOIN projects p ON p.id = d.project_id
				 WHERE p.project_slug = 'fwthrottle' AND d.device_slug = 'dev'
				   AND l.message LIKE '%firmware too old%'`,
			)
			.get() as { n: number };
		expect(count.n).toBe(1);
	});

	test("command the firmware did not announce fails with command_not_supported before the timeout", async () => {
		const token = await setupRig("fwcaps");
		const device = await srv.connectDevice(token, "fwcaps", "dev");
		device.sendConnected({ capabilities: ["reboot", "set_gpio_state"] });
		await Bun.sleep(100);

		const started = Date.now();
		const res = await srv.post("/v1/projects/fwcaps/devices/dev/command", {
			token,
			body: { type: "i2c_scan", payload: { bus: 0 } },
		});
		const elapsed = Date.now() - started;
		expect(res.status).toBe(400);
		expect((res.body as { code?: string }).code).toBe("command_not_supported");
		expect((res.body as { error: string }).error).toContain("i2c_scan");
		expect((res.body as { hint?: string }).hint).toContain("devicesdk flash");
		// Fails fast: well under the 5 s command timeout, and no frame was sent.
		expect(elapsed).toBeLessThan(1000);
		await expectNoCommand(device);
		await device.close();
	});

	test("handshake telemetry is exposed in the device status", async () => {
		const token = await setupRig("fwtelemetry");
		const device = await srv.connectDevice(token, "fwtelemetry", "dev");
		device.sendConnected({
			telemetry: {
				uptime_ms: 123456,
				free_heap_bytes: 98765,
				largest_free_block_bytes: 54321,
				rssi_dbm: -61,
				reset_reason: "command_reboot",
			},
		});
		await Bun.sleep(100);

		const res = await srv.get("/v1/projects/fwtelemetry/devices/dev/status", {
			token,
		});
		expect(res.status).toBe(200);
		const result = (res.body as { result: { telemetry: unknown } }).result;
		expect(result.telemetry).toEqual({
			uptime_ms: 123456,
			free_heap_bytes: 98765,
			largest_free_block_bytes: 54321,
			rssi_dbm: -61,
			reset_reason: "command_reboot",
		});
		await device.close();
	});

	test("the device log says that the fail-safe outputs were used", async () => {
		const token = await setupRig("fwfailsafe");
		const device = await srv.connectDevice(token, "fwfailsafe", "dev");
		device.sendConnected({ telemetry: { failsafe_applied: true } });
		await Bun.sleep(100);

		const res = await srv.get("/v1/projects/fwfailsafe/devices/dev/logs", {
			token,
		});
		expect(res.text).toContain("set its fail-safe outputs");
		await device.close();
	});

	test("old offline readings leave the board when the script sets none", async () => {
		const token = await setupRig("fwoffline");
		const device = await srv.connectDevice(token, "fwoffline", "dev");
		device.sendConnected({ telemetry: { offline_readings: 1 } });
		let command: Record<string, unknown>;
		do command = await device.ackNext("command_ack");
		while (command.type !== "configure_offline_readings");
		expect(command.payload).toMatchObject({ readings: [] });
		await device.close();
	});

	test("old local rules leave the board when the script sets none", async () => {
		const token = await setupRig("fwrules");
		const device = await srv.connectDevice(token, "fwrules", "dev");
		device.sendConnected({ telemetry: { local_rules: 2 } });
		let command: Record<string, unknown>;
		do command = await device.ackNext("command_ack");
		while (command.type !== "configure_local_rules");
		expect(command.payload).toEqual({ rules: [] });
		await device.close();
	});

	test("trust state and build_seq are exposed in the device status", async () => {
		const token = await setupRig("fwtrust");
		const device = await srv.connectDevice(token, "fwtrust", "dev");
		device.sendConnected({
			firmwareVersion: "0.3.3+0000000042",
			buildSeq: 42,
			trustSeq: 7,
			otaKeyIds: ["ba7816bf8f01cfea"],
			caIds: ["0123456789abcdef"],
		});
		await Bun.sleep(100);

		const res = await srv.get("/v1/projects/fwtrust/devices/dev/status", {
			token,
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					build_seq: number;
					trust_seq: number;
					ota_key_ids: string[];
					ca_ids: string[];
				};
			}
		).result;
		expect(result.build_seq).toBe(42);
		expect(result.trust_seq).toBe(7);
		expect(result.ota_key_ids).toEqual(["ba7816bf8f01cfea"]);
		expect(result.ca_ids).toEqual(["0123456789abcdef"]);
		await device.close();
	});

	test("malformed trust fields are dropped without rejecting the handshake", async () => {
		const token = await setupRig("fwbtrust");
		const device = await srv.connectDevice(token, "fwbtrust", "dev");
		device.sendConnected({
			firmwareVersion: "0.3.3+0000000042",
			trustSeq: -1,
			otaKeyIds: ["nope"],
			caIds: [42 as unknown as string],
		});
		await Bun.sleep(100);

		const res = await srv.get("/v1/projects/fwbtrust/devices/dev/status", {
			token,
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					connected: boolean;
					build_seq: number;
					trust_seq: number | null;
					ota_key_ids: string[];
					ca_ids: string[];
				};
			}
		).result;
		expect(result.connected).toBe(true);
		expect(result.build_seq).toBe(42);
		expect(result.trust_seq).toBeNull();
		expect(result.ota_key_ids).toEqual([]);
		expect(result.ca_ids).toEqual([]);
		await device.close();
	});

	test("malformed telemetry is dropped without rejecting the handshake", async () => {
		const token = await setupRig("fwbadtel");
		const device = await srv.connectDevice(token, "fwbadtel", "dev");
		// A negative uptime is advisory: the server keeps the device online and
		// drops the whole telemetry object.
		device.sendConnected({ telemetry: { uptime_ms: -1 } as never });
		await Bun.sleep(100);

		const res = await srv.get("/v1/projects/fwbadtel/devices/dev/status", {
			token,
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as { result: { connected: boolean; telemetry: unknown } }
		).result;
		expect(result.connected).toBe(true);
		expect(result.telemetry).toBeNull();
		await device.close();
	});

	test("telemetry is live-only: a disconnect or a handshake without it clears it", async () => {
		const token = await setupRig("fwlive");
		const first = await srv.connectDevice(token, "fwlive", "dev");
		first.sendConnected({ telemetry: { reset_reason: "power_on" } });
		await Bun.sleep(100);

		const withTel = await srv.get("/v1/projects/fwlive/devices/dev/status", {
			token,
		});
		expect(
			(
				withTel.body as {
					result: { telemetry: { reset_reason?: string } | null };
				}
			).result.telemetry?.reset_reason,
		).toBe("power_on");

		await first.close();
		await Bun.sleep(100);
		const offline = await srv.get("/v1/projects/fwlive/devices/dev/status", {
			token,
		});
		expect(
			(offline.body as { result: { connected: boolean; telemetry: unknown } })
				.result,
		).toMatchObject({ connected: false, telemetry: null });

		const second = await srv.connectDevice(token, "fwlive", "dev");
		second.sendConnected();
		await Bun.sleep(100);
		const noTel = await srv.get("/v1/projects/fwlive/devices/dev/status", {
			token,
		});
		expect(
			(noTel.body as { result: { connected: boolean; telemetry: unknown } })
				.result,
		).toMatchObject({ connected: true, telemetry: null });
		await second.close();
	});

	test("invalid payloads are rejected at the HTTP contract, before the device", async () => {
		const token = await setupRig("fwpayload");
		const device = await srv.connectDevice(token, "fwpayload", "dev");
		device.sendConnected();
		await Bun.sleep(100);

		const started = Date.now();
		const res = await srv.post("/v1/projects/fwpayload/devices/dev/command", {
			token,
			body: {
				type: "uart_read",
				payload: { port: 1, bytes_to_read: 8, timeout_ms: 60_000 },
			},
		});
		expect(res.status).toBe(400);
		expect((res.body as { code?: string }).code).toBe("invalid_argument");
		expect((res.body as { error: string }).error).toContain(
			"invalid timeoutMs",
		);
		expect((res.body as { hint?: string }).hint).toBeTruthy();
		// Fails fast and nothing was forwarded to the firmware.
		expect(Date.now() - started).toBeLessThan(1000);
		await expectNoCommand(device);
		await device.close();
	});

	test("reconnect without a fresh handshake does not reuse the persisted matrix", async () => {
		const token = await setupRig("fwreconnect");
		const first = await srv.connectDevice(token, "fwreconnect", "dev");
		first.sendConnected({ capabilities: ["reboot", "get_temperature"] });
		await Bun.sleep(100);
		await first.close();

		// Same device reconnects but never sends device_connected. The persisted
		// matrix (status-only) must not authorize commands on this socket.
		const second = await srv.connectDevice(token, "fwreconnect", "dev");
		await Bun.sleep(100);
		const blocked = await srv.post(
			"/v1/projects/fwreconnect/devices/dev/command",
			{ token, body: { type: "get_temperature", payload: {} } },
		);
		expect(blocked.status).toBe(503);
		expect((blocked.body as { code?: string }).code).toBe(
			"handshake_incomplete",
		);
		await expectNoCommand(second);

		// A fresh handshake re-enables exactly the announced set.
		second.sendConnected({ capabilities: ["reboot", "get_temperature"] });
		await Bun.sleep(100);
		const cmdPromise = srv.post(
			"/v1/projects/fwreconnect/devices/dev/command",
			{
				token,
				body: { type: "get_temperature", payload: {} },
			},
		);
		const cmd = await second.nextCommand();
		second.respond(String(cmd.id), "temperature_result", { celsius: 21 });
		const ok = await cmdPromise;
		expect(ok.status).toBe(200);
		await second.close();
	});

	test("announced commands still reach the firmware", async () => {
		const token = await setupRig("fwok");
		const device = await srv.connectDevice(token, "fwok", "dev");
		device.sendConnected({ capabilities: ["reboot", "i2c_scan"] });
		await Bun.sleep(100);

		const cmdPromise = srv.post("/v1/projects/fwok/devices/dev/command", {
			token,
			body: { type: "i2c_scan", payload: { bus: 0 } },
		});
		const cmd = await device.nextCommand();
		expect(cmd.type).toBe("i2c_scan");
		device.respond(String(cmd.id), "i2c_scan_result", {
			bus: 0,
			addresses_found: [],
		});
		const res = await cmdPromise;
		expect(res.status).toBe(200);
		await device.close();
	});

	test("two device_connected frames chain without an already-connected error", async () => {
		const token = await setupRig("duphs");
		const device = await srv.connectDevice(token, "duphs", "dev");
		const deviceId = (
			srv.db
				.query(
					`SELECT d.id AS id FROM devices d JOIN projects p ON p.id = d.project_id
					 WHERE p.project_slug = 'duphs' AND d.device_slug = 'dev'`,
				)
				.get() as { id: string }
		).id;
		const readLifecycle = () =>
			(
				srv.db
					.query(
						`SELECT message FROM device_logs
						 WHERE device_id = ?1 AND level = 'log'
						   AND message IN ('["connected"]', '["disconnected"]')
						 ORDER BY created_at, rowid`,
					)
					.all(deviceId) as { message: string }[]
			).map((row) => row.message);
		const waitUntil = async (predicate: () => boolean, what: string) => {
			const deadline = Date.now() + 5_000;
			while (Date.now() < deadline) {
				if (predicate()) return;
				await Bun.sleep(25);
			}
			throw new Error(`timed out waiting for ${what}`);
		};

		device.sendConnected();
		// Wait for the first onDeviceConnect to run instead of sleeping a fixed
		// interval: script loading can take longer under load/coverage, and
		// sending the second frame too early turns the test into a race.
		await waitUntil(
			() => readLifecycle().includes('["connected"]'),
			"first onDeviceConnect log",
		);

		const stopAck = device.startAutoAck();
		device.sendConnected();
		// Wait for the chained handshake to enter its reconnect transition
		// before issuing the endpoint command, so the command really exercises
		// serialization behind the chained connect.
		await waitUntil(
			() => readLifecycle().length >= 2,
			"reconnect transition (disconnect log)",
		);
		// An endpoint command issued during the reconnect/connect transition
		// must be serialized behind the chained handshake.
		const res = await srv.post("/v1/projects/duphs/devices/dev/command", {
			token,
			// `mode` is required by the command contract (and by the firmware);
			// the HTTP contract now rejects incomplete payloads up front.
			body: { type: "get_pin_state", payload: { pin: 1, mode: "digital" } },
		});
		expect(res.status).toBe(200);
		stopAck();

		await waitUntil(
			() => readLifecycle().length >= 3,
			"chained reconnect (second connect log)",
		);
		// Order, not counts: first connect, replacement disconnect, reconnect.
		// rowid is the insertion-order tie-breaker when two logs share a ms.
		const lifecycle = readLifecycle();
		expect(lifecycle).toEqual([
			'["connected"]',
			'["disconnected"]',
			'["connected"]',
		]);

		const errors = srv.db
			.query(
				"SELECT message FROM device_logs WHERE device_id = ?1 AND level = 'error'",
			)
			.all(deviceId) as { message: string }[];
		expect(errors.some((e) => e.message.includes("already connected"))).toBe(
			false,
		);
		expect(
			errors.some((e) => e.message.includes("Failed to start device engine")),
		).toBe(false);
		const status = await srv.get("/v1/projects/duphs/devices/dev/status", {
			token,
		});
		expect(
			(status.body as { result: { last_error: unknown } }).result.last_error,
		).toBeNull();
		await device.close();
	});

	test("rejects a second live socket with WS_CLOSE_REPLACED (4001)", async () => {
		const token = await setupRig("replace");
		const first = await srv.connectDevice(token, "replace", "dev");
		first.sendConnected();
		// give the first socket a moment to register as the live one
		await Bun.sleep(150);
		const second = await srv.connectDevice(token, "replace", "dev");
		second.sendConnected();

		await Bun.sleep(300);
		expect(first.closed).toBe(true);
		expect(first.closeCode).toBe(4001);
		await second.close();
	});

	test("socket replacement rejects pending commands immediately", async () => {
		const token = await setupRig("replace-pending");
		const first = await srv.connectDevice(token, "replace-pending", "dev");
		first.sendConnected();
		await Bun.sleep(100);

		// Start a REST command but never let the device respond.
		const cmdPromise = srv.post(
			"/v1/projects/replace-pending/devices/dev/command",
			{
				token,
				body: { type: "get_temperature", payload: {} },
			},
		);

		// Replace the socket before the 5-second command timeout elapses.
		await first.nextCommand(2000);
		const second = await srv.connectDevice(token, "replace-pending", "dev");
		await Bun.sleep(300);

		const res = await cmdPromise;
		// Immediate rejection produces 500, not the 504 timeout path.
		expect(res.status).toBe(500);
		expect((res.body as { error: string }).error).toContain(
			"Replaced by a new device connection",
		);

		await second.close();
	});

	test("command to a connected device that errors → 500", async () => {
		const token = await setupRig("cmderr");
		const device = await srv.connectDevice(token, "cmderr", "dev");
		device.sendConnected();
		await Bun.sleep(100);

		const cmdPromise = srv.post("/v1/projects/cmderr/devices/dev/command", {
			token,
			body: { type: "get_temperature", payload: {} },
		});
		const cmd = await device.nextCommand();
		device.respond(String(cmd.id), "command_error", { error: "boom" });
		const res = await cmdPromise;
		expect(res.status).toBe(500);
		expect((res.body as { success: boolean }).success).toBe(false);
		await device.close();
	});

	test("command with no device response → 504 timeout", async () => {
		const token = await setupRig("timeout");
		const device = await srv.connectDevice(token, "timeout", "dev");
		device.sendConnected();
		await Bun.sleep(100);

		// Never respond; the session's 5s ack timeout fires.
		const res = await srv.post("/v1/projects/timeout/devices/dev/command", {
			token,
			body: { type: "get_temperature", payload: {} },
		});
		expect(res.status).toBe(504);
		await device.close();
	}, 15000);

	test("structured hardware messages broadcast as state events", async () => {
		const token = await setupRig("hw");
		const watcher = await srv.connectWatcher(token, "hw", "dev");
		const device = await srv.connectDevice(token, "hw", "dev");
		device.sendConnected();
		await watcher.waitFor((e) => e.event === "status");

		device.send({
			id: "",
			type: "gpio_state_changed",
			payload: { pin: 12, state: "high" },
		});
		const gpio = await watcher.waitFor(
			(e) =>
				e.event === "state" &&
				(e.data as { entity_id: string }).entity_id === "gpio_pin_12",
		);
		expect((gpio.data as { value: string }).value).toBe("high");

		device.send({
			id: "",
			type: "pin_state_update",
			payload: { pin: 3, value: 512 },
		});
		await watcher.waitFor(
			(e) =>
				e.event === "state" &&
				(e.data as { entity_id: string }).entity_id === "gpio_pin_3_analog",
		);

		watcher.close();
		await device.close();
	});

	test("malformed device frames are ignored without dropping the socket", async () => {
		const token = await setupRig("malformed");
		const device = await srv.connectDevice(token, "malformed", "dev");
		device.sendConnected();
		await Bun.sleep(50);
		// invalid schema (missing required `type`)
		device.send({ foo: "bar" } as Record<string, unknown>);
		// ping keepalive - never wakes user code, never counts as usage
		device.send({ type: "ping", payload: {} });
		await Bun.sleep(100);

		// the device is still the live session: a command still round-trips
		const status = await srv.get("/v1/projects/malformed/devices/dev/status", {
			token,
		});
		expect(
			(status.body as { result: { connected: boolean } }).result.connected,
		).toBe(true);
		await device.close();
	});

	test("watcher backfill replays seeded logs oldest-first then history_complete", async () => {
		const token = await setupRig("backfill");
		// Resolve the device UUID to seed device_logs directly.
		const deviceRow = srv.db
			.query(
				`SELECT d.id FROM devices d
				 JOIN projects p ON p.id = d.project_id
				 WHERE d.device_slug = 'dev' AND p.project_slug = 'backfill'`,
			)
			.get() as { id: string };
		const now = Date.now();
		for (let i = 0; i < 5; i++) {
			srv.db
				.query(
					"INSERT INTO device_logs (id, device_id, level, message, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
				)
				.run(
					crypto.randomUUID(),
					deviceRow.id,
					i % 2 === 0 ? "info" : "warn",
					`log-${i}`,
					now + i,
				);
		}

		const watcher = await srv.connectWatcher(token, "backfill", "dev", {
			backfillLimit: 10,
		});
		const done = await watcher.waitFor((e) => e.event === "history_complete");
		expect(done).toBeTruthy();
		const replayed = watcher.events.filter(
			(e) => e.event === "log" && e.replay,
		);
		expect(replayed.length).toBe(5);
		// oldest first
		expect((replayed[0].data as { message: string }).message).toBe("log-0");
		watcher.close();
	});

	test("disconnect runs onDeviceDisconnect and marks the device offline", async () => {
		const token = await setupRig("disc");
		const device = await srv.connectDevice(token, "disc", "dev");
		device.sendConnected();
		await Bun.sleep(100);
		await device.close();
		await Bun.sleep(200);
		const status = await srv.get("/v1/projects/disc/devices/dev/status", {
			token,
		});
		expect(
			(status.body as { result: { connected: boolean } }).result.connected,
		).toBe(false);
	});

	test("rejects device connection with a versionId belonging to another device", async () => {
		const token = await setupRig("scope");
		await srv.post("/v1/projects/scope/devices", {
			token,
			body: { device_id: "other" },
		});

		const upload = await srv.put("/v1/projects/scope/devices/dev/script", {
			token,
			body: { script: RIG_SCRIPT, entrypoint: "Rig" },
		});
		expect(upload.status).toBe(201);
		const otherVersionId = (upload.body as { result: { version_id: string } })
			.result.version_id;

		// Connecting `other` with `dev`'s versionId must fail before the socket
		// upgrade, so the WebSocket open promise rejects.
		await expect(
			srv.connectDevice(token, "scope", "other", otherVersionId),
		).rejects.toThrow();
	});

	test("connected_seconds accrue incrementally while connected and flush at teardown", async () => {
		const token = await setupRig("usage");
		const deviceRow = srv.db
			.query(
				`SELECT d.id FROM devices d
				 JOIN projects p ON p.id = d.project_id
				 WHERE d.device_slug = 'dev' AND p.project_slug = 'usage'`,
			)
			.get() as { id: string };

		const device = await srv.connectDevice(token, "usage", "dev");
		device.sendConnected();
		await Bun.sleep(3200); // several 1 s accrual ticks

		// Usage is persisted long before teardown (crash-safe), not dumped
		// into the disconnect bucket.
		const during = srv.db
			.query(
				"SELECT COALESCE(SUM(connected_seconds), 0) AS s FROM device_usage WHERE device_id = ?1",
			)
			.get(deviceRow.id) as { s: number };
		expect(during.s).toBeGreaterThanOrEqual(2);

		const openAt = (
			srv.db
				.query("SELECT last_connected_at AS t FROM devices WHERE id = ?1")
				.get(deviceRow.id) as { t: number }
		).t;

		await device.close();
		await Bun.sleep(200); // teardown flush runs

		const after = srv.db
			.query(
				"SELECT COALESCE(SUM(connected_seconds), 0) AS s FROM device_usage WHERE device_id = ?1",
			)
			.get(deviceRow.id) as { s: number };
		// Delta accounting: each flush counts whole seconds and drops the
		// sub-second remainder, so the total is bounded by the wall-clock
		// elapsed and can trail it by at most one truncation per flush.
		const elapsed = Math.floor((Date.now() - openAt) / 1000);
		expect(after.s).toBeLessThanOrEqual(elapsed);
		expect(after.s).toBeGreaterThanOrEqual(elapsed - 5);
	}, 15000);

	test("kv put rejects oversized keys and values without writing", async () => {
		const auth = await srv.register({
			email: `kvsizes-${crypto.randomUUID()}@example.com`,
		});
		await srv.post("/v1/projects", {
			token: auth.token,
			body: { project_slug: "kvsizes" },
		});
		await srv.post("/v1/projects/kvsizes/devices", {
			token: auth.token,
			body: { device_id: "dev" },
		});
		await srv.put("/v1/projects/kvsizes/devices/dev/script", {
			token: auth.token,
			body: {
				script: `
export class KvLimits {
	constructor(ctx, env) { this.env = env; }
	async onMessage(message) {
		try {
			if (message.type === "big_key") {
				await this.env.DEVICE.kv.put("x".repeat(200), 1);
			} else if (message.type === "big_value") {
				await this.env.DEVICE.kv.put("k", "x".repeat(70 * 1024));
			} else if (message.type === "ok") {
				await this.env.DEVICE.kv.put("k", "v");
			}
			console.log("kv ok", message.type);
		} catch (e) {
			console.error("kv error", String(e && e.message));
		}
	}
}`,
				entrypoint: "KvLimits",
			},
		});

		const watcher = await srv.connectWatcher(auth.token, "kvsizes", "dev");
		const device = await srv.connectDevice(auth.token, "kvsizes", "dev");
		device.sendConnected();
		await watcher.waitFor((e) => e.event === "status");

		device.send({ type: "big_key", payload: {} });
		const keyErr = await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				(e.data as { message: string }).message.includes("kv error") &&
				(e.data as { message: string }).message.includes("128"),
		);
		expect(keyErr).toBeTruthy();

		device.send({ type: "big_value", payload: {} });
		const valErr = await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				(e.data as { message: string }).message.includes("kv error") &&
				(e.data as { message: string }).message.includes("65536"),
		);
		expect(valErr).toBeTruthy();

		device.send({ type: "ok", payload: {} });
		await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				(e.data as { message: string }).message.includes("kv ok"),
		);

		// Only the accepted write landed in device_kv.
		const kvDeviceRow = srv.db
			.query(
				`SELECT d.id FROM devices d
				 JOIN projects p ON p.id = d.project_id
				 WHERE d.device_slug = 'dev' AND p.project_slug = 'kvsizes'`,
			)
			.get() as { id: string };
		const keys = (
			srv.db
				.query("SELECT key FROM device_kv WHERE device_id = ?1")
				.all(kvDeviceRow.id) as { key: string }[]
		).map((r) => r.key);
		expect(keys).toEqual(["k"]);

		watcher.close();
		await device.close();
	});
});
