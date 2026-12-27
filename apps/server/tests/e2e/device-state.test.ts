import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer } from "../harness";

// Plans/014 + plans/016 F3.5: entity state persisted, replayed to watchers,
// exposed over REST, and cleaned up with the device.

const EMITTER_SCRIPT = `
export class Emitter {
	constructor(ctx, env) { this.env = env; }
	async onDeviceConnect() {}
	async onDeviceDisconnect() {}
	async onMessage(message) {
		const D = this.env.DEVICE;
		switch (message.type) {
			case "temp": await D.emitState("temperature", 21.5); break;
			case "temp2": await D.emitState("temperature", 22.5); break;
			case "hum": await D.emitState("humidity", 40); break;
			case "obj": await D.emitState("config", { mode: "auto", n: 2 }); break;
			case "bad": await D.emitState("Bad Entity", 1); break;
		}
	}
}
`;

let srv: TestServer;
let token: string;
let projectSlug: string;

beforeAll(async () => {
	srv = await TestServer.start();
	const scaffold = await srv.scaffold({ projectSlug: "state" });
	token = scaffold.auth.token;
	projectSlug = scaffold.projectSlug;
	const upload = await srv.put(
		`/v1/projects/${projectSlug}/devices/dev/script`,
		{ token, body: { script: EMITTER_SCRIPT, entrypoint: "Emitter" } },
	);
	if (upload.status !== 201) throw new Error(upload.text);
});
afterAll(() => srv.stop());

interface StateResult {
	states: {
		entity_id: string;
		value: unknown;
		source: string;
		updated_at?: number;
		created_at?: number;
	}[];
	next_cursor?: string | null;
}

function deviceUuid(): string {
	const row = srv.db
		.query(
			`SELECT d.id AS id FROM devices d JOIN projects p ON p.id = d.project_id
			 WHERE p.project_slug = ?1 AND d.device_slug = 'dev'`,
		)
		.get(projectSlug) as { id: string };
	return row.id;
}

describe("persisted entity state", () => {
	test("a new watcher gets the last pin and temperature readings", async () => {
		const s = await srv.scaffold({ projectSlug: "readings" });
		await srv.put("/v1/projects/readings/devices/dev/script", {
			token: s.auth.token,
			body: { script: EMITTER_SCRIPT, entrypoint: "Emitter" },
		});
		const connect = () => srv.connectWatcher(s.auth.token, "readings", "dev");
		const device = await srv.connectDevice(s.auth.token, "readings", "dev");
		device.send({
			type: "gpio_state_changed",
			payload: { pin: 9, state: "high" },
		});
		device.send({
			type: "gpio_state_changed",
			payload: { pin: 9, state: "low" },
		});
		device.send({ type: "temperature_result", payload: { celsius: 26.5 } });
		await Bun.sleep(100);
		const watcher = await connect();
		const value = async (entityId: string) =>
			(
				(
					await watcher.waitFor(
						(event) =>
							event.event === "state" &&
							event.replay === true &&
							(event.data as { entity_id?: string }).entity_id === entityId,
					)
				).data as { value: unknown }
			).value;
		expect(await value("gpio_pin_9")).toBe("low");
		expect(await value("temperature")).toBe(26.5);
		watcher.close();
		await device.close();
	});

	test("emissions persist, replay to a new watcher and answer REST", async () => {
		const watcher = await srv.connectWatcher(token, projectSlug, "dev");
		const device = await srv.connectDevice(token, projectSlug, "dev");
		device.sendConnected();
		await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { connected: boolean }).connected,
		);

		device.send({ type: "temp", payload: {} });
		device.send({ type: "hum", payload: {} });
		device.send({ type: "obj", payload: {} });

		await watcher.waitFor(
			(event) =>
				event.event === "state" &&
				(event.data as { entity_id?: string }).entity_id === "config",
		);

		// Latest values over REST, JSON-parsed.
		const latest = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/state`,
			{
				token,
			},
		);
		expect(latest.status).toBe(200);
		const states = (latest.body as { result: StateResult }).result.states;
		expect(states.map((row) => row.entity_id)).toEqual([
			"config",
			"humidity",
			"temperature",
		]);
		expect(states.find((row) => row.entity_id === "temperature")?.value).toBe(
			21.5,
		);
		expect(states.find((row) => row.entity_id === "config")?.value).toEqual({
			mode: "auto",
			n: 2,
		});

		// History for one entity, ascending.
		const history = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/state/temperature`,
			{ token },
		);
		expect(history.status).toBe(200);
		const page = (history.body as { result: StateResult }).result;
		expect(page.states).toHaveLength(1);
		expect(page.states[0]).toMatchObject({
			entity_id: "temperature",
			value: 21.5,
			source: "user",
		});
		expect(page.next_cursor).toBeNull();

		// Invalid persisted JSON must be skipped during replay, not sent
		// double-encoded.
		srv.db
			.query(
				`INSERT INTO device_entity_state_latest
				 (device_id, entity_id, value, source, updated_at)
				 VALUES (?1, 'corrupt', '{not-json', 'user', ?2)`,
			)
			.run(deviceUuid(), Date.now());

		// A watcher that attaches after the emission still gets the values as
		// replay frames.
		const lateWatcher = await srv.connectWatcher(token, projectSlug, "dev");
		for (const entityId of ["temperature", "humidity"]) {
			const frame = await lateWatcher.waitFor(
				(event) =>
					event.event === "state" &&
					(event.data as { entity_id?: string }).entity_id === entityId &&
					event.replay === true,
			);
			expect(frame.replay).toBe(true);
			// Replay frames now carry the server-side updated_at (additive).
			expect(typeof (frame.data as { updated_at?: number }).updated_at).toBe(
				"number",
			);
		}

		await Bun.sleep(100);
		expect(
			lateWatcher.events.some(
				(event) =>
					event.event === "state" &&
					(event.data as { entity_id?: string }).entity_id === "corrupt",
			),
		).toBe(false);

		// A newer reading updates the last-known value.
		device.send({ type: "temp2", payload: {} });
		const deadline = Date.now() + 3000;
		let value: unknown;
		while (Date.now() < deadline) {
			const res = await srv.get(
				`/v1/projects/${projectSlug}/devices/dev/state`,
				{ token },
			);
			value = (res.body as { result: StateResult }).result.states.find(
				(row) => row.entity_id === "temperature",
			)?.value;
			if (value === 22.5) break;
			await Bun.sleep(25);
		}
		expect(value).toBe(22.5);

		watcher.close();
		lateWatcher.close();
		await device.close();
	});

	test("an invalid entity id is broadcast but never persisted", async () => {
		const watcher = await srv.connectWatcher(token, projectSlug, "dev");
		const device = await srv.connectDevice(token, projectSlug, "dev");
		device.sendConnected();
		await watcher.waitFor(
			(event) =>
				event.event === "status" &&
				(event.data as { connected: boolean }).connected,
		);
		device.send({ type: "bad", payload: {} });
		// Still broadcast to live watchers (protocol unchanged)...
		const liveBad = await watcher.waitFor(
			(event) =>
				event.event === "state" &&
				(event.data as { entity_id?: string }).entity_id === "Bad Entity",
		);
		expect((liveBad.data as { value: number }).value).toBe(1);

		const latest = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/state`,
			{
				token,
			},
		);
		const states = (latest.body as { result: StateResult }).result.states;
		expect(states.some((row) => row.entity_id === "Bad Entity")).toBe(false);

		const invalid = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/state/NotAnEntity`,
			{ token },
		);
		expect(invalid.status).toBe(400);

		watcher.close();
		await device.close();
	});

	test("unknown project/device is a 404 and since filters history", async () => {
		const missing = await srv.get(`/v1/projects/nope/devices/dev/state`, {
			token,
		});
		expect(missing.status).toBe(404);

		const future = await srv.get(
			`/v1/projects/${projectSlug}/devices/dev/state/temperature?since=${Date.now() + 60_000}`,
			{ token },
		);
		expect(future.status).toBe(200);
		expect((future.body as { result: StateResult }).result.states).toHaveLength(
			0,
		);
	});

	test("deleting the device removes state rows", async () => {
		expect(
			(
				srv.db
					.query(
						"SELECT COUNT(*) AS n FROM device_entity_state_latest WHERE device_id = ?1",
					)
					.get(deviceUuid()) as { n: number }
			).n,
		).toBeGreaterThan(0);

		// Capture the live session, then delete: deleteDevice must destroy it
		// before removing the state rows, so a later emit from that session is
		// a no-op and cannot resurrect orphan rows (#255).
		const project = srv.db
			.query("SELECT id FROM projects WHERE project_slug = ?1")
			.get(projectSlug) as { id: string };
		const session = srv.services.DEVICE.get(project.id, deviceUuid());

		const deleted = await srv.delete(
			`/v1/projects/${projectSlug}/devices/dev`,
			{ token },
		);
		expect(deleted.status).toBe(200);
		session.emitState("late_value", 1);
		await Bun.sleep(50);

		for (const table of [
			"device_entity_states",
			"device_entity_state_latest",
		]) {
			const row = srv.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
				n: number;
			};
			expect(row.n).toBe(0);
		}
	});

	test("a watcher that closes during a batched replay is ignored safely", async () => {
		const scaffold = await srv.scaffold({ projectSlug: "replayclose" });
		const project = srv.db
			.query("SELECT id FROM projects WHERE project_slug = 'replayclose'")
			.get() as { id: string };
		const device = srv.db
			.query(
				"SELECT d.id AS id FROM devices d JOIN projects p ON p.id = d.project_id WHERE p.project_slug = 'replayclose' AND d.device_slug = 'dev'",
			)
			.get() as { id: string };
		// More entities than one replay batch, so batches run in timers.
		const insert = srv.db.prepare(
			"INSERT INTO device_entity_state_latest (device_id, entity_id, value, source, updated_at) VALUES (?1, ?2, ?3, 'user', ?4)",
		);
		for (let i = 0; i < 120; i++) {
			insert.run(
				device.id,
				`sensor_${String(i).padStart(3, "0")}`,
				String(i),
				1000,
			);
		}

		const watcher = await srv.connectWatcher(
			scaffold.auth.token,
			"replayclose",
			"dev",
		);
		// Close while later batches are still scheduled.
		watcher.close();
		await Bun.sleep(150);

		// The session is still healthy: the close must not throw inside the
		// batch timer, and requests keep working.
		const status = await srv.get(
			`/v1/projects/replayclose/devices/dev/status`,
			{ token: scaffold.auth.token },
		);
		expect(status.status).toBe(200);
		expect(project.id).toBeTruthy();
	});
});

describe("readings from the time without a server", () => {
	test("go to the history with their own time, once", async () => {
		const s = await srv.scaffold({ projectSlug: "offline" });
		const { token } = s.auth;
		await srv.put("/v1/projects/offline/devices/dev/script", {
			token,
			body: { script: EMITTER_SCRIPT, entrypoint: "Emitter" },
		});
		const device = await srv.connectDevice(token, "offline", "dev");
		device.sendConnected();
		const now = Math.floor(Date.now() / 1000);
		const send = async (batch: number, readings: unknown) => {
			device.send({ type: "offline_readings", payload: { batch, readings } });
			let answer: { type?: string; payload?: unknown };
			do answer = (await device.nextCommand()) as typeof answer;
			while (answer.type !== "offline_readings_ack");
			return answer.payload as { batch: number; now: number };
		};

		const answer = await send(1, []);
		expect(answer.batch).toBe(1);
		expect(Math.abs(answer.now - now)).toBeLessThan(5);

		const readings = [
			{ entity_id: "room", value: 20.5, at: now - 120 },
			{ entity_id: "room", value: 20.5, at: now - 60 },
			{ entity_id: "room", value: 1, at: 100 }, // A board without a clock
			{ entity_id: "door", value: 1, at: now + 5000 },
		];
		await send(2, readings);
		await send(3, readings); // The board did not get the answer

		const history = await srv.get(
			"/v1/projects/offline/devices/dev/state/room",
			{ token },
		);
		const { states } = (history.body as { result: StateResult }).result;
		expect(states.map(({ value, created_at }) => [value, created_at])).toEqual([
			[20.5, (now - 120) * 1000],
			[20.5, (now - 60) * 1000],
		]);
		expect(states[0].source).toBe("offline");

		const latest = await srv.get("/v1/projects/offline/devices/dev/state", {
			token,
		});
		const door = (latest.body as { result: StateResult }).result.states.find(
			({ entity_id }) => entity_id === "door",
		);
		expect(door?.updated_at).toBeLessThanOrEqual(Date.now());

		// An older reading does not replace a newer value.
		await send(4, [{ entity_id: "room", value: 9, at: now - 600 }]);
		const after = await srv.get("/v1/projects/offline/devices/dev/state", {
			token,
		});
		expect(
			(after.body as { result: StateResult }).result.states.find(
				({ entity_id }) => entity_id === "room",
			)?.value,
		).toBe(20.5);
		await device.close();
	});
});
