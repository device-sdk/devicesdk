import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer, type TestUser } from "../harness";

let srv: TestServer;
let userA: TestUser;
let projectSlug: string;

beforeAll(async () => {
	srv = await TestServer.start();
	userA = await srv.register({ email: `a-${crypto.randomUUID()}@example.com` });
	const proj = await srv.post("/v1/projects", {
		token: userA.token,
		body: { project_slug: "devs", name: "Devices Project" },
	});
	expect(proj.status).toBe(201);
	projectSlug = "devs";
});

afterAll(() => srv.stop());

function devicesPath(slug = projectSlug) {
	return `/v1/projects/${slug}/devices`;
}

describe("device create", () => {
	test("creates a device (201) with expected shape", async () => {
		const res = await srv.post(devicesPath(), {
			token: userA.token,
			body: {
				device_id: "sensor-one",
				name: "Sensor One",
				description: "desc",
			},
		});
		expect(res.status).toBe(201);
		const body = res.body as {
			success: boolean;
			result: {
				id: string;
				device_id: string;
				name: string | null;
				description: string | null;
				created_at: number;
			};
		};
		expect(body.success).toBe(true);
		expect(body.result.device_id).toBe("sensor-one");
		expect(body.result.name).toBe("Sensor One");
		expect(body.result.description).toBe("desc");
		expect(typeof body.result.id).toBe("string");
		expect(typeof body.result.created_at).toBe("number");
	});

	test("creates a device with only device_id (name/description null)", async () => {
		const res = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "bare-device" },
		});
		expect(res.status).toBe(201);
		const result = (res.body as { result: { name: null; description: null } })
			.result;
		expect(result.name).toBeNull();
		expect(result.description).toBeNull();
	});

	test("rejects invalid device_id format (400)", async () => {
		// Uppercase + starts with a digit / invalid chars -> 400 from explicit regex check.
		const res = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "1Invalid_ID" },
		});
		expect(res.status).toBe(400);
		expect((res.body as { success: boolean }).success).toBe(false);
	});

	test("rejects duplicate device_id (409)", async () => {
		const first = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "dup-device" },
		});
		expect(first.status).toBe(201);
		const dup = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "dup-device" },
		});
		expect(dup.status).toBe(409);
		expect((dup.body as { error: string }).error).toContain("already exists");
	});

	test("returns 404 when project does not exist", async () => {
		const res = await srv.post(devicesPath("no-such-project"), {
			token: userA.token,
			body: { device_id: "ghost-device" },
		});
		expect(res.status).toBe(404);
		expect((res.body as { error: string }).error).toContain(
			"Project not found",
		);
	});
});

describe("device list", () => {
	test("lists devices (populated, paginated shape)", async () => {
		const res = await srv.get(devicesPath(), { token: userA.token });
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					items: Array<{ device_id: string }>;
					page: number;
					per_page: number;
					has_more: boolean;
				};
			}
		).result;
		expect(Array.isArray(result.items)).toBe(true);
		expect(result.items.length).toBeGreaterThan(0);
		expect(result.page).toBe(1);
		expect(result.per_page).toBe(50);
		expect(result.has_more).toBe(false);
		const ids = result.items.map((d) => d.device_id);
		expect(ids).toContain("sensor-one");
	});

	test("respects pagination has_more", async () => {
		const res = await srv.get(devicesPath(), {
			token: userA.token,
			query: { per_page: 1 },
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as { result: { items: unknown[]; has_more: boolean } }
		).result;
		expect(result.items.length).toBe(1);
		expect(result.has_more).toBe(true);
	});

	test("empty list for a project with no devices", async () => {
		await srv.post("/v1/projects", {
			token: userA.token,
			body: { project_slug: "empty", name: "Empty" },
		});
		const res = await srv.get(devicesPath("empty"), { token: userA.token });
		expect(res.status).toBe(200);
		const result = (res.body as { result: { items: unknown[] } }).result;
		expect(result.items.length).toBe(0);
	});

	test("returns 404 listing devices of unknown project", async () => {
		const res = await srv.get(devicesPath("nope"), { token: userA.token });
		expect(res.status).toBe(404);
	});
});

describe("device get", () => {
	test("gets a single device (200) with full shape", async () => {
		const res = await srv.get(`${devicesPath()}/sensor-one`, {
			token: userA.token,
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					id: string;
					device_id: string;
					name: string | null;
					current_version_id: string | null;
					last_connected_at: number | null;
					created_at: number;
					updated_at: number;
				};
			}
		).result;
		expect(result.device_id).toBe("sensor-one");
		expect(result.current_version_id).toBeNull();
		expect(result.last_connected_at).toBeNull();
		expect(typeof result.created_at).toBe("number");
		expect(typeof result.updated_at).toBe("number");
	});

	test("returns 404 for unknown device", async () => {
		const res = await srv.get(`${devicesPath()}/missing-device`, {
			token: userA.token,
		});
		expect(res.status).toBe(404);
		expect((res.body as { error: string }).error).toContain("Device not found");
	});

	test("returns 404 for device in unknown project", async () => {
		const res = await srv.get(`${devicesPath("nope")}/sensor-one`, {
			token: userA.token,
		});
		expect(res.status).toBe(404);
		expect((res.body as { error: string }).error).toContain(
			"Project not found",
		);
	});
});

describe("device update", () => {
	test("updates name + description (200)", async () => {
		const res = await srv.put(`${devicesPath()}/sensor-one`, {
			token: userA.token,
			body: { name: "Renamed", description: "new desc" },
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					name: string | null;
					description: string | null;
					updated_at: number;
				};
			}
		).result;
		expect(result.name).toBe("Renamed");
		expect(result.description).toBe("new desc");
		expect(typeof result.updated_at).toBe("number");

		// Persisted: GET reflects the change.
		const after = await srv.get(`${devicesPath()}/sensor-one`, {
			token: userA.token,
		});
		expect((after.body as { result: { name: string } }).result.name).toBe(
			"Renamed",
		);
	});

	test("clears a field with empty string (-> null)", async () => {
		const res = await srv.put(`${devicesPath()}/sensor-one`, {
			token: userA.token,
			body: { description: "" },
		});
		expect(res.status).toBe(200);
		expect(
			(res.body as { result: { description: string | null } }).result
				.description,
		).toBeNull();
	});

	test("returns 404 updating unknown device", async () => {
		const res = await srv.put(`${devicesPath()}/missing-device`, {
			token: userA.token,
			body: { name: "x" },
		});
		expect(res.status).toBe(404);
	});
});

describe("device status (offline)", () => {
	test("reports connected:false for an offline device with full shape", async () => {
		const res = await srv.get(`${devicesPath()}/sensor-one/status`, {
			token: userA.token,
		});
		expect(res.status).toBe(200);
		const result = (
			res.body as {
				result: {
					connected: boolean;
					connected_since: number | null;
					last_connected_at: number | null;
					current_version_id: string | null;
				};
			}
		).result;
		expect(result.connected).toBe(false);
		expect(result.connected_since).toBeNull();
		expect(result.last_connected_at).toBeNull();
		expect(result.current_version_id).toBeNull();
	});

	test("returns 404 for status of unknown device", async () => {
		const res = await srv.get(`${devicesPath()}/missing-device/status`, {
			token: userA.token,
		});
		expect(res.status).toBe(404);
	});

	test("returns 404 for status in unknown project", async () => {
		const res = await srv.get(`${devicesPath("nope")}/sensor-one/status`, {
			token: userA.token,
		});
		expect(res.status).toBe(404);
	});
});

describe("device delete", () => {
	test("deletes a device (200) and it is then gone (404)", async () => {
		const create = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "to-delete" },
		});
		expect(create.status).toBe(201);

		const del = await srv.delete(`${devicesPath()}/to-delete`, {
			token: userA.token,
		});
		expect(del.status).toBe(200);
		const result = (
			del.body as { result: { deleted: boolean; device_id: string } }
		).result;
		expect(result.deleted).toBe(true);
		expect(result.device_id).toBe("to-delete");

		const get = await srv.get(`${devicesPath()}/to-delete`, {
			token: userA.token,
		});
		expect(get.status).toBe(404);
	});

	test("deletes device_kv, device_logs and device_usage rows (no orphans)", async () => {
		const create = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "orphans" },
		});
		expect(create.status).toBe(201);
		const deviceId = (create.body as { result: { id: string } }).result.id;
		const projectId = (
			srv.db
				.query("SELECT project_id FROM devices WHERE id = ?")
				.get(deviceId) as {
				project_id: string;
			}
		).project_id;

		// These tables have no FK to devices - deletion must remove them.
		srv.db
			.query(
				"INSERT INTO device_kv (device_id, key, value, updated_at) VALUES (?, ?, ?, ?)",
			)
			.run(deviceId, "k", "1", Date.now());
		srv.db
			.query(
				"INSERT INTO device_logs (id, device_id, level, message, created_at) VALUES (?, ?, 'info', 'm', ?)",
			)
			.run(crypto.randomUUID(), deviceId, Date.now());
		srv.db
			.query(
				"INSERT INTO device_usage (device_id, project_id, bucket_ts, messages_in) VALUES (?, ?, ?, 1)",
			)
			.run(deviceId, projectId, Date.now());

		// Managed firmware tokens are keyed by project:device UUIDs.
		const tokenDescription = `${projectId}:${deviceId} authentication token`;
		srv.db
			.query(
				"INSERT INTO tokens (id, user_id, token_hash, last_four, created_at, description, managed, scope) VALUES (?, ?, ?, 'abcd', ?, ?, 1, 'hardware')",
			)
			.run(
				crypto.randomUUID(),
				userA.user.id,
				`hash-${crypto.randomUUID()}`,
				Date.now(),
				tokenDescription,
			);

		const del = await srv.delete(`${devicesPath()}/orphans`, {
			token: userA.token,
		});
		expect(del.status).toBe(200);

		const tokenRow = srv.db
			.query("SELECT COUNT(*) as c FROM tokens WHERE description = ?")
			.get(tokenDescription) as { c: number };
		expect(tokenRow.c).toBe(0);

		for (const table of ["device_kv", "device_logs", "device_usage"]) {
			const row = srv.db
				.query(`SELECT COUNT(*) as c FROM ${table} WHERE device_id = ?`)
				.get(deviceId) as { c: number };
			expect(row.c).toBe(0);
		}
	});

	test("deleting a device with an open session blocks late writes and leaves no rows", async () => {
		const create = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "dispose" },
		});
		expect(create.status).toBe(201);
		const deviceId = (create.body as { result: { id: string } }).result.id;

		const script = `
export class Slow {
	constructor(ctx, env) { this.env = env; }
	async onMessage(message) {
		if (message.type === "slow") {
			await new Promise((resolve) => setTimeout(resolve, 400));
			console.log("late-write");
			await this.env.DEVICE.kv.put("late", 1);
		}
	}
}
`;
		const up = await srv.put(`${devicesPath()}/dispose/script`, {
			token: userA.token,
			body: { script, entrypoint: "Slow" },
		});
		expect(up.status).toBe(201);

		const device = await srv.connectDevice(userA.token, projectSlug, "dispose");
		device.sendConnected();
		await Bun.sleep(100);
		device.send({ type: "slow", payload: {} });
		await Bun.sleep(50); // handler is now sleeping inside dispatch

		const del = await srv.delete(`${devicesPath()}/dispose`, {
			token: userA.token,
		});
		expect(del.status).toBe(200);

		// The socket is closed and later frames/writes cannot recreate rows.
		await Bun.sleep(600);
		try {
			device.send({ type: "slow", payload: {} });
		} catch {
			/* socket already closed */
		}
		await Bun.sleep(100);
		expect(device.closed).toBe(true);

		for (const table of ["device_kv", "device_logs", "device_usage"]) {
			const row = srv.db
				.query(`SELECT COUNT(*) as c FROM ${table} WHERE device_id = ?`)
				.get(deviceId) as { c: number };
			expect(row.c).toBe(0);
		}
		const devRow = srv.db
			.query("SELECT COUNT(*) as c FROM devices WHERE id = ?")
			.get(deviceId) as { c: number };
		expect(devRow.c).toBe(0);
	}, 15000);

	test("deleting a device with an onCron pending does not recreate cron state", async () => {
		const create = await srv.post(devicesPath(), {
			token: userA.token,
			body: { device_id: "cron-dispose" },
		});
		expect(create.status).toBe(201);
		const deviceId = (create.body as { result: { id: string } }).result.id;

		const script = `
export class SlowCron {
	constructor(ctx, env) { this.env = env; }
	get crons() { return { tick: "*/5 * * * *" }; }
	async onMessage() {}
	async onCron(name) {
		console.log("cron-start", name);
		await new Promise((resolve) => setTimeout(resolve, 500));
		console.log("cron-end", name);
	}
}
`;
		const up = await srv.put(`${devicesPath()}/cron-dispose/script`, {
			token: userA.token,
			body: { script, entrypoint: "SlowCron" },
		});
		expect(up.status).toBe(201);

		// Seed a near-future cron fire so the timer arms without waiting for a
		// minute boundary; initializeCrons preserves a future nextFireAt.
		srv.db
			.query(
				`INSERT INTO device_kv (device_id, key, value, updated_at)
				 VALUES (?, '__internal:cron_schedules', ?, ?)`,
			)
			.run(
				deviceId,
				JSON.stringify({
					tick: { cron: "*/5 * * * *", nextFireAt: Date.now() + 1200 },
				}),
				Date.now(),
			);

		const watcher = await srv.connectWatcher(
			userA.token,
			projectSlug,
			"cron-dispose",
		);
		const device = await srv.connectDevice(
			userA.token,
			projectSlug,
			"cron-dispose",
		);
		device.sendConnected();
		await watcher.waitFor(
			(e) =>
				e.event === "log" &&
				(e.data as { message?: string } | undefined)?.message?.includes(
					"cron-start",
				) === true,
		);

		// Delete while onCron is still sleeping; its late schedule write must
		// not recreate device_kv after the delete transaction.
		const del = await srv.delete(`${devicesPath()}/cron-dispose`, {
			token: userA.token,
		});
		expect(del.status).toBe(200);

		await Bun.sleep(800);
		for (const table of ["device_kv", "device_logs", "device_usage"]) {
			const row = srv.db
				.query(`SELECT COUNT(*) as c FROM ${table} WHERE device_id = ?`)
				.get(deviceId) as { c: number };
			expect(row.c).toBe(0);
		}
		watcher.close();
		await device.close();
	}, 15000);

	test("returns 404 deleting unknown device", async () => {
		const res = await srv.delete(`${devicesPath()}/missing-device`, {
			token: userA.token,
		});
		expect(res.status).toBe(404);
	});
});

describe("cross-user isolation", () => {
	test("user B cannot see or mutate user A's project/device", async () => {
		const userB = await srv.register({
			email: `b-${crypto.randomUUID()}@example.com`,
		});

		// User B sees A's project slug as a non-existent project (scoped by user_id).
		const list = await srv.get(devicesPath(), { token: userB.token });
		expect(list.status).toBe(404);

		const get = await srv.get(`${devicesPath()}/sensor-one`, {
			token: userB.token,
		});
		expect(get.status).toBe(404);

		const update = await srv.put(`${devicesPath()}/sensor-one`, {
			token: userB.token,
			body: { name: "hijack" },
		});
		expect(update.status).toBe(404);

		const del = await srv.delete(`${devicesPath()}/sensor-one`, {
			token: userB.token,
		});
		expect(del.status).toBe(404);

		const status = await srv.get(`${devicesPath()}/sensor-one/status`, {
			token: userB.token,
		});
		expect(status.status).toBe(404);

		// And A's device is still intact.
		const stillThere = await srv.get(`${devicesPath()}/sensor-one`, {
			token: userA.token,
		});
		expect(stillThere.status).toBe(200);
	});

	test("unauthenticated requests are rejected", async () => {
		const res = await srv.get(devicesPath());
		expect(res.status).toBe(401);
	});
});
