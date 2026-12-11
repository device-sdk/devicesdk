import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installCrashIsolation } from "../../src/runtime/crashIsolation";
import { TestServer } from "../harness";

// A user script that schedules an asynchronous throw from a device handler.
// Before crash isolation this killed the whole server process (uncaught
// exception in a timer callback). The timer runs inside the script's async
// context, so the error must be persisted to device_logs and the server must
// keep answering requests.
const CRASHY_SCRIPT = `
export class Crashy {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() { console.log("crashy connected"); }
	async onMessage(message) {
		if (message.type === "explode") {
			setTimeout(() => {
				throw new Error("script-timer-explosion");
			}, 5);
			console.log("explosion scheduled");
		}
	}
}
`;

let srv: TestServer;
let exitCodes: number[];
let isolation: ReturnType<typeof installCrashIsolation>;

beforeAll(async () => {
	srv = await TestServer.start();
	// The test process plays the role of server.ts: install the same hooks
	// with an exit spy so a regression fails the assertion instead of killing
	// the test runner.
	exitCodes = [];
	isolation = installCrashIsolation({
		logger: { error() {} },
		exit: (code) => {
			exitCodes.push(code);
		},
	});
});

afterAll(async () => {
	isolation.uninstall();
	await srv.stop();
});

async function waitFor<T>(
	fn: () => T | undefined | null,
	timeoutMs = 3000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = fn();
		if (value !== undefined && value !== null) return value;
		await Bun.sleep(25);
	}
	throw new Error("waitFor timed out");
}

describe("script crash isolation", () => {
	test("an async throw in a script timer is logged and does not kill the server", async () => {
		const { auth, projectSlug, deviceSlug, deviceId } = await srv.scaffold({
			projectSlug: "crash",
			deviceSlug: "dev",
		});
		const upload = await srv.put(
			`/v1/projects/${projectSlug}/devices/${deviceSlug}/script`,
			{
				token: auth.token,
				body: { script: CRASHY_SCRIPT, entrypoint: "Crashy" },
			},
		);
		expect(upload.status).toBe(201);

		const device = await srv.connectDevice(auth.token, projectSlug, deviceSlug);
		device.sendConnected();
		device.send({ type: "explode", payload: {} });

		const log = await waitFor(() => {
			const row = srv.db
				.query(
					"SELECT level, message FROM device_logs WHERE device_id = ?1 AND level = 'error' ORDER BY created_at DESC LIMIT 1",
				)
				.get(deviceId) as { level: string; message: string } | null;
			return row ?? undefined;
		});

		expect(log.level).toBe("error");
		expect(log.message).toContain("script-timer-explosion");
		expect(exitCodes).toEqual([]);

		// The process is still healthy after the script failure.
		const health = await srv.get("/health");
		expect(health.status).toBe(200);
		const me = await srv.get("/v1/user/me", { token: auth.token });
		expect(me.status).toBe(200);

		await device.close();
	}, 15000);
});
