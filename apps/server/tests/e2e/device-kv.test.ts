import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer, type TestUser } from "../harness";

const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface KvEntry {
	key: string;
	value: string | null;
	updated_at: number;
	truncated: boolean;
	value_bytes: number;
}

interface KvListBody {
	success: true;
	result: {
		entries: KvEntry[];
		next_cursor: string | null;
		max_value_bytes: number;
	};
}

let srv: TestServer;
let owner: TestUser;
let projectSlug: string;
let deviceSlug: string;
let deviceId: string;

function kvPath(p = projectSlug, d = deviceSlug): string {
	return `/v1/projects/${p}/devices/${d}/kv`;
}

function seedKv(
	device: string,
	entries: { key: string; value: string | null; updated_at?: number }[],
): void {
	for (const entry of entries) {
		srv.db
			.query(
				"INSERT OR REPLACE INTO device_kv (device_id, key, value, updated_at) VALUES (?1, ?2, ?3, ?4)",
			)
			.run(device, entry.key, entry.value, entry.updated_at ?? 1000);
	}
}

async function mcpCall(
	name: string,
	args: Record<string, unknown>,
	token = owner.token,
): Promise<{
	isError: boolean;
	structured?: Record<string, unknown>;
	text: string;
}> {
	const res = await srv.post("/mcp", {
		token,
		body: {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		},
		headers: MCP_HEADERS,
	});
	const result = (
		res.body as {
			result?: {
				content?: { text: string }[];
				structuredContent?: Record<string, unknown>;
				isError?: boolean;
			};
		}
	).result;
	return {
		isError: result?.isError === true,
		structured: result?.structuredContent,
		text: result?.content?.[0]?.text ?? "",
	};
}

beforeAll(async () => {
	srv = await TestServer.start();
	const scaffold = await srv.scaffold({
		projectSlug: "kv-inspector",
		deviceSlug: "dev",
	});
	owner = scaffold.auth;
	projectSlug = scaffold.projectSlug;
	deviceSlug = scaffold.deviceSlug;
	const row = srv.db
		.query(
			`SELECT d.id AS id FROM devices d JOIN projects p ON p.id = d.project_id
			 WHERE p.project_slug = ?1 AND d.device_slug = ?2`,
		)
		.get(projectSlug, deviceSlug) as { id: string };
	deviceId = row.id;
});
afterAll(() => srv.stop());

describe("device kv", () => {
	test("returns an empty page on a fresh device", async () => {
		const fresh = await srv.scaffold({
			projectSlug: "kv-empty",
			deviceSlug: "dev",
		});
		const res = await srv.get(kvPath(fresh.projectSlug), {
			token: fresh.auth.token,
		});
		expect(res.status).toBe(200);
		const body = res.body as KvListBody;
		expect(body.result).toEqual({
			entries: [],
			next_cursor: null,
			max_value_bytes: 4096,
		});
	});

	test("lists user keys sorted, hides __internal: keys and returns raw JSON values", async () => {
		seedKv(deviceId, [
			{ key: "zeta", value: JSON.stringify({ n: 2 }), updated_at: 222 },
			{ key: "alpha", value: JSON.stringify({ n: 1 }), updated_at: 111 },
			{ key: "prefix:two", value: '"two"', updated_at: 300 },
			{ key: "prefix:one", value: '"one"', updated_at: 301 },
			{ key: "a/b key", value: "null", updated_at: 400 },
			{ key: "__internal:cron_schedules", value: "{}", updated_at: 999 },
		]);
		const res = await srv.get(kvPath(), { token: owner.token });
		expect(res.status).toBe(200);
		const body = res.body as KvListBody;
		expect(body.result.entries.map((e) => e.key)).toEqual([
			"a/b key",
			"alpha",
			"prefix:one",
			"prefix:two",
			"zeta",
		]);
		expect(body.result.entries.find((e) => e.key === "alpha")).toEqual({
			key: "alpha",
			value: '{"n":1}',
			updated_at: 111,
			truncated: false,
			value_bytes: 7,
		});
		expect(res.text).not.toContain("__internal");
		expect(body.result.next_cursor).toBeNull();
	});

	test("filters by literal case-sensitive prefix", async () => {
		const prefix = await srv.get(kvPath(), {
			token: owner.token,
			query: { prefix: "prefix:" },
		});
		expect(prefix.status).toBe(200);
		expect(
			(prefix.body as KvListBody).result.entries.map((e) => e.key),
		).toEqual(["prefix:one", "prefix:two"]);

		const slash = await srv.get(kvPath(), {
			token: owner.token,
			query: { prefix: "a/b" },
		});
		expect((slash.body as KvListBody).result.entries.map((e) => e.key)).toEqual(
			["a/b key"],
		);

		const wrongCase = await srv.get(kvPath(), {
			token: owner.token,
			query: { prefix: "PREFIX:" },
		});
		expect((wrongCase.body as KvListBody).result.entries).toEqual([]);
	});

	test("paginates with an opaque cursor and validates limits/cursor", async () => {
		const page1 = await srv.get(kvPath(), {
			token: owner.token,
			query: { limit: 2 },
		});
		expect(page1.status).toBe(200);
		const body1 = page1.body as KvListBody;
		expect(body1.result.entries.map((e) => e.key)).toEqual([
			"a/b key",
			"alpha",
		]);
		const cursor1 = body1.result.next_cursor;
		expect(cursor1).toBeTruthy();
		if (!cursor1) throw new Error("expected page 1 cursor");

		const page2 = await srv.get(kvPath(), {
			token: owner.token,
			query: { limit: 2, cursor: cursor1 },
		});
		const body2 = page2.body as KvListBody;
		expect(body2.result.entries.map((e) => e.key)).toEqual([
			"prefix:one",
			"prefix:two",
		]);
		const cursor2 = body2.result.next_cursor;
		expect(cursor2).toBeTruthy();
		if (!cursor2) throw new Error("expected page 2 cursor");

		const page3 = await srv.get(kvPath(), {
			token: owner.token,
			query: { limit: 2, cursor: cursor2 },
		});
		const body3 = page3.body as KvListBody;
		expect(body3.result.entries.map((e) => e.key)).toEqual(["zeta"]);
		expect(body3.result.next_cursor).toBeNull();

		const badCursor = await srv.get(kvPath(), {
			token: owner.token,
			query: { cursor: "not-a-cursor" },
		});
		expect(badCursor.status).toBe(400);
		expect((badCursor.body as { code: string }).code).toBe("invalid_cursor");
		expect(badCursor.text).not.toContain("alpha");

		for (const limit of [0, 999]) {
			const bad = await srv.get(kvPath(), {
				token: owner.token,
				query: { limit },
			});
			expect(bad.status).toBe(400);
		}
	});

	test("truncates oversized values and flags them on list and single read", async () => {
		const longValue = JSON.stringify({ blob: "x".repeat(5000) });
		seedKv(deviceId, [{ key: "big", value: longValue, updated_at: 500 }]);
		const list = await srv.get(kvPath(), {
			token: owner.token,
			query: { prefix: "big" },
		});
		const entry = (list.body as KvListBody).result.entries[0];
		expect(entry?.key).toBe("big");
		if (!entry) throw new Error("expected big entry");
		expect(entry.truncated).toBe(true);
		expect(entry.value_bytes).toBe(Buffer.byteLength(longValue, "utf8"));
		expect(Buffer.byteLength(entry.value ?? "", "utf8")).toBeLessThanOrEqual(
			4096,
		);

		const single = await srv.get(`${kvPath()}/big`, { token: owner.token });
		expect(single.status).toBe(200);
		const singleEntry = (
			single.body as { result: { entry: KvEntry; max_value_bytes: number } }
		).result.entry;
		expect(singleEntry.truncated).toBe(true);
		expect(singleEntry.value_bytes).toBe(entry.value_bytes);
		expect(
			(single.body as { result: { max_value_bytes: number } }).result
				.max_value_bytes,
		).toBe(4096);

		// Clean up the oversized fixture so later MCP assertions see the small
		// list only.
		srv.db
			.query("DELETE FROM device_kv WHERE device_id = ?1 AND key = 'big'")
			.run(deviceId);
	});

	test("reads a single key including keys with slash, and hides internal/missing as 404", async () => {
		const slash = await srv.get(
			`${kvPath()}/${encodeURIComponent("a/b key")}`,
			{ token: owner.token },
		);
		expect(slash.status).toBe(200);
		expect(
			(
				slash.body as {
					result: { entry: KvEntry };
				}
			).result.entry,
		).toEqual({
			key: "a/b key",
			value: "null",
			updated_at: 400,
			truncated: false,
			value_bytes: 4,
		});

		const missing = await srv.get(`${kvPath()}/does-not-exist`, {
			token: owner.token,
		});
		expect(missing.status).toBe(404);
		expect(missing.text).not.toContain("alpha");

		const internal = await srv.get(
			`${kvPath()}/${encodeURIComponent("__internal:cron_schedules")}`,
			{ token: owner.token },
		);
		expect(internal.status).toBe(404);
		expect((internal.body as { error: string }).error).toBe("KV key not found");
		const internalRow = srv.db
			.query(
				"SELECT 1 AS ok FROM device_kv WHERE device_id = ?1 AND key = '__internal:cron_schedules'",
			)
			.get(deviceId);
		expect(internalRow).not.toBeNull();
	});

	test("writes and deletes one key, which the script then sees", async () => {
		const at = (key: string) => `${kvPath()}/${encodeURIComponent(key)}`;
		const put = (key: string, body: unknown, token = owner.token) =>
			srv.put(at(key), { token, body });
		expect((await put("a/b c", { value: { on: true } })).status).toBe(200);
		expect(
			(await srv.get(at("a/b c"), { token: owner.token })).body,
		).toMatchObject({ result: { entry: { value: '{"on":true}' } } });
		expect((await put("empty", { value: null })).status).toBe(200);
		expect((await put("empty", {})).status).toBe(400);
		expect((await put("__internal:cron_schedules", { value: 1 })).status).toBe(
			400,
		);
		expect((await put("big", { value: "x".repeat(65_536) })).status).toBe(400);
		expect((await put("k".repeat(129), { value: 1 })).status).toBe(400);
		for (const status of [200, 404]) {
			const res = await srv.delete(at("a/b c"), { token: owner.token });
			expect(res.status).toBe(status);
		}
		expect(
			(
				await srv.delete(at("__internal:cron_schedules"), {
					token: owner.token,
				})
			).status,
		).toBe(404);
		expect((await srv.delete(at("empty"), { token: owner.token })).status).toBe(
			200,
		);
	});

	test("requires read scope and enforces strict owner/device isolation", async () => {
		const unauthList = await srv.get(kvPath());
		const unauthGet = await srv.get(`${kvPath()}/alpha`);
		expect(unauthList.status).toBe(401);
		expect(unauthGet.status).toBe(401);

		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["write"], description: "write only kv check" },
		});
		const writeToken = (created.body as { result: { token: string } }).result
			.token;
		const deniedList = await srv.get(kvPath(), { token: writeToken });
		const deniedGet = await srv.get(`${kvPath()}/alpha`, {
			token: writeToken,
		});
		expect(deniedList.status).toBe(403);
		expect(deniedGet.status).toBe(403);
		expect(deniedList.text).not.toContain("alpha");
		expect(deniedGet.text).not.toContain('{"n":1}');

		const other = await srv.register({
			email: `kv-other-${crypto.randomUUID()}@example.com`,
		});
		await srv.post("/v1/projects", {
			token: other.token,
			body: { project_slug: "kv-other-proj" },
		});
		await srv.post("/v1/projects/kv-other-proj/devices", {
			token: other.token,
			body: { device_id: "dev" },
		});
		const crossList = await srv.get(kvPath(), { token: other.token });
		const crossGet = await srv.get(`${kvPath()}/alpha`, {
			token: other.token,
		});
		expect(crossList.status).toBe(404);
		expect(crossGet.status).toBe(404);
		expect(crossList.body).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(crossGet.body).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(crossList.text).not.toContain("alpha");
		expect(crossGet.text).not.toContain("alpha");
		expect(crossGet.text).not.toContain('{"n":1}');

		// Same owner, but a device slug from another project must not resolve.
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "kv-other-device-proj" },
		});
		await srv.post("/v1/projects/kv-other-device-proj/devices", {
			token: owner.token,
			body: { device_id: "other" },
		});
		const crossDevice = await srv.get(kvPath(projectSlug, "other"), {
			token: owner.token,
		});
		const crossDeviceGet = await srv.get(
			`${kvPath(projectSlug, "other")}/alpha`,
			{ token: owner.token },
		);
		expect(crossDevice.status).toBe(404);
		expect(crossDeviceGet.status).toBe(404);
		expect(crossDevice.body).toEqual({
			success: false,
			error: "Device not found",
		});
	});

	test("MCP devicesdk_device_kv is paginated and marks values untrusted", async () => {
		const list = await mcpCall("devicesdk_device_kv", {
			projectId: projectSlug,
			deviceId: deviceSlug,
			prefix: "prefix:",
			limit: 1,
		});
		expect(list.isError).toBe(false);
		const result = list.structured?.result as {
			entries: KvEntry[];
			next_cursor: string | null;
			max_value_bytes: number;
			content_trust: string;
			untrusted_fields: string[];
		};
		expect(result.entries.map((e) => e.key)).toEqual(["prefix:one"]);
		expect(result.next_cursor).toBeTruthy();
		expect(result.max_value_bytes).toBe(4096);
		expect(result.content_trust).toBe("untrusted");
		expect(result.untrusted_fields).toContain("entries[].value");

		const single = await mcpCall("devicesdk_device_kv", {
			projectId: projectSlug,
			deviceId: deviceSlug,
			key: "alpha",
		});
		expect(single.isError).toBe(false);
		const singleResult = single.structured?.result as {
			entry: KvEntry;
			content_trust: string;
		};
		expect(singleResult.entry.key).toBe("alpha");
		expect(singleResult.entry.value).toBe('{"n":1}');
		expect(singleResult.content_trust).toBe("untrusted");

		const missing = await mcpCall("devicesdk_device_kv", {
			projectId: projectSlug,
			deviceId: deviceSlug,
			key: "missing-key",
		});
		expect(missing.isError).toBe(true);
		expect(missing.text).not.toContain("alpha");

		const target = { projectId: projectSlug, deviceId: deviceSlug, key: "mcp" };
		const wrote = await mcpCall("devicesdk_kv_set", { ...target, value: [1] });
		expect(wrote.isError).toBe(false);
		const read = await mcpCall("devicesdk_device_kv", target);
		expect(read.text).toContain("[1]");
		const deleted = await mcpCall("devicesdk_kv_delete", target);
		expect(deleted.structured).toMatchObject({ result: { deleted: true } });
	});
});
