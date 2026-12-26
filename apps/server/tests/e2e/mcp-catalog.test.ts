import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { ToolName } from "../../src/mcp/catalog";
import { TOOL_OUTPUT_SCHEMAS } from "../../src/mcp/contracts";
import {
	type DeviceSim,
	deviceScriptSource,
	TestServer,
	type TestUser,
} from "../harness";

/**
 * F2.4 catalogue, lifecycle group: project/device CRUD (with the admin+confirm
 * delete branch), batch deploy, device-token rotation and diagnostics. Every
 * successful structuredContent is validated against the tool's outputSchema,
 * including plan results.
 */
const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface ToolOutcome {
	isError: boolean;
	result?: Record<string, unknown>;
	error?: {
		code: string;
		hint: string;
		retryable: boolean;
		details?: Record<string, unknown>;
	};
}

function toolCall(name: string, args: Record<string, unknown> = {}) {
	return {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	};
}

let srv: TestServer;
let owner: TestUser;
let device: DeviceSim | undefined;

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-catalog-${crypto.randomUUID()}@example.com`,
	});
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "catalog", name: "Catalog" },
	});
	await srv.post("/v1/projects/catalog/devices", {
		token: owner.token,
		body: { device_id: "dev", name: "Dev" },
	});
	// A device that never had a script: exercises the "no version yet" paths.
	await srv.post("/v1/projects/catalog/devices", {
		token: owner.token,
		body: { device_id: "fresh", name: "Fresh" },
	});
	// A scripted device for the token-rotation socket test.
	await srv.post("/v1/projects/catalog/devices", {
		token: owner.token,
		body: { device_id: "rotate-dev", name: "Rotate" },
	});
	await srv.put("/v1/projects/catalog/devices/rotate-dev/script", {
		token: owner.token,
		body: { script: deviceScriptSource(), entrypoint: "Entry" },
	});
	await srv.put("/v1/projects/catalog/devices/dev/script", {
		token: owner.token,
		body: { script: deviceScriptSource(), entrypoint: "Entry" },
	});
});

afterAll(async () => {
	await device?.close();
	await srv.stop();
});

async function call(
	name: ToolName,
	args: Record<string, unknown> = {},
	token = owner.token,
): Promise<ToolOutcome & { structured?: Record<string, unknown> }> {
	const res = await srv.post("/mcp", {
		token,
		body: toolCall(name, args),
		headers: MCP_HEADERS,
	});
	const result = (
		res.body as {
			result?: {
				content: { text: string }[];
				structuredContent?: Record<string, unknown>;
				isError: boolean;
			};
		}
	).result;
	return {
		isError: result?.isError === true,
		result: result?.structuredContent?.result as
			| Record<string, unknown>
			| undefined,
		error: result?.structuredContent?.error as ToolOutcome["error"],
		structured: result?.structuredContent,
	};
}

/** Asserts success and that structuredContent satisfies the tool's schema. */
async function expectOk(
	name: ToolName,
	args: Record<string, unknown> = {},
	token = owner.token,
): Promise<Record<string, unknown>> {
	const outcome = await call(name, args, token);
	expect({
		name,
		isError: outcome.isError,
		error: outcome.error,
	}).toEqual({ name, isError: false, error: undefined });
	const parsed = TOOL_OUTPUT_SCHEMAS[name].safeParse(outcome.structured);
	expect({
		name,
		ok: parsed.success,
		issues: parsed.error?.issues,
	}).toEqual({ name, ok: true, issues: undefined });
	return outcome.result ?? {};
}

async function makeToken(scopes: string[]): Promise<string> {
	const created = await srv.post("/v1/tokens", {
		token: owner.token,
		body: { scopes, description: `catalog ${scopes.join("+")}` },
	});
	return (created.body as { result: { token: string } }).result.token;
}

describe("project lifecycle", () => {
	test("create_project returns the project; a duplicate is a conflict", async () => {
		const created = await expectOk("devicesdk_create_project", {
			projectSlug: "lifecycle",
			name: "Lifecycle",
		});
		expect(created.project_slug).toBe("lifecycle");

		const dup = await call("devicesdk_create_project", {
			projectSlug: "lifecycle",
			name: "Again",
		});
		expect(dup.error?.code).toBe("conflict");
		expect(dup.error?.retryable).toBe(false);
	});

	test("update_project renames, and delete needs admin + confirm", async () => {
		await expectOk("devicesdk_create_project", {
			projectSlug: "to-delete",
			name: "Temp",
		});
		const renamed = await expectOk("devicesdk_update_project", {
			projectId: "to-delete",
			name: "Temp renamed",
		});
		expect(renamed.name).toBe("Temp renamed");

		const plan = await expectOk("devicesdk_update_project", {
			projectId: "to-delete",
			action: "delete",
		});
		expect(plan.requires_confirmation).toBe(true);
		expect(plan.executed).toBe(false);
		expect(typeof plan.plan_token).toBe("string");

		// A read+write token cannot delete (the delete branch is admin).
		const writer = await makeToken(["read", "write"]);
		const denied = await call(
			"devicesdk_update_project",
			{ projectId: "to-delete", action: "delete", confirm: true },
			writer,
		);
		expect(denied.error?.code).toBe("insufficient_scope");
		expect(denied.error?.details?.required).toEqual(["admin"]);

		// The same write token can still update.
		const updated = await expectOk(
			"devicesdk_update_project",
			{ projectId: "to-delete", description: "by writer" },
			writer,
		);
		expect(updated.description).toBe("by writer");

		// Plan after the update so the state precondition is current.
		const deletePlan = await expectOk("devicesdk_update_project", {
			projectId: "to-delete",
			action: "delete",
		});
		const deleted = await expectOk("devicesdk_update_project", {
			projectId: "to-delete",
			action: "delete",
			confirm: true,
			plan_token: deletePlan.plan_token,
		});
		expect(deleted.deleted).toBe(true);
		expect(deleted.project_slug).toBe("to-delete");
	});
});

describe("device lifecycle", () => {
	test("create_device returns flash instructions next to the row", async () => {
		const created = await expectOk("devicesdk_create_device", {
			projectId: "catalog",
			deviceId: "dev2",
			name: "Dev 2",
		});
		expect(created.device_id).toBe("dev2");
		const flash = created.flash as Record<string, unknown>;
		expect(flash.firmware_path).toBe(
			"/v1/projects/catalog/devices/dev2/firmware",
		);
		expect(flash.requires_scope).toBe("hardware");
	});

	test("update_device renames and deletes with confirm", async () => {
		const renamed = await expectOk("devicesdk_update_device", {
			projectId: "catalog",
			deviceId: "dev2",
			name: "Dev two",
		});
		expect(renamed.name).toBe("Dev two");

		const plan = await expectOk("devicesdk_update_device", {
			projectId: "catalog",
			deviceId: "dev2",
			action: "delete",
		});
		expect(plan.requires_confirmation).toBe(true);
		expect(typeof plan.plan_token).toBe("string");

		const writer = await makeToken(["read", "write"]);
		const denied = await call(
			"devicesdk_update_device",
			{
				projectId: "catalog",
				deviceId: "dev2",
				action: "delete",
				confirm: true,
			},
			writer,
		);
		expect(denied.error?.code).toBe("insufficient_scope");

		const deleted = await expectOk("devicesdk_update_device", {
			projectId: "catalog",
			deviceId: "dev2",
			action: "delete",
			confirm: true,
			plan_token: plan.plan_token,
		});
		expect(deleted.deleted).toBe(true);
	});

	test("a read+write token cannot delete a device, and confirm must be boolean", async () => {
		const writer = await makeToken(["read", "write"]);
		const denied = await call(
			"devicesdk_update_device",
			{
				projectId: "catalog",
				deviceId: "fresh",
				action: "delete",
				confirm: true,
			},
			writer,
		);
		expect(denied.error?.code).toBe("insufficient_scope");
		expect(denied.error?.details?.required).toEqual(["admin"]);

		// confirm: "true" (string) is rejected by the input schema, not treated
		// as true.
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_update_device", {
				projectId: "catalog",
				deviceId: "fresh",
				action: "delete",
				confirm: "true",
			}),
			headers: MCP_HEADERS,
		});
		const result = (
			res.body as { result?: { isError: boolean; content: { text: string }[] } }
		).result;
		expect(result?.isError).toBe(true);
		expect(result?.content[0]?.text ?? "").toContain("Invalid arguments");
	});

	test("delete plans for a missing project/device are not_found", async () => {
		const missingProject = await call("devicesdk_update_project", {
			projectId: "ghost-project",
			action: "delete",
		});
		expect(missingProject.error?.code).toBe("not_found");

		const missingDevice = await call("devicesdk_update_device", {
			projectId: "catalog",
			deviceId: "ghost-device",
			action: "delete",
		});
		expect(missingDevice.error?.code).toBe("not_found");
	});
});

describe("deploy_batch", () => {
	test("validates scripts, plans, and deploys with per-device status", async () => {
		const invalid = await call("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: { dev: { script: "export class Other {}", entrypoint: "Nope" } },
			dry_run: true,
		});
		expect(invalid.error?.code).toBe("invalid_request");
		expect(JSON.stringify(invalid.error?.details?.errors)).toContain(
			"Script does not export",
		);

		device = await srv.connectDevice(owner.token, "catalog", "dev");
		device.startAutoAck();
		device.sendConnected();
		// The plan holds the state of the device: let the handshake finish first.
		for (let i = 0; i < 100; i++) {
			const { body } = await srv.get(
				"/v1/projects/catalog/devices/dev/status",
				{ token: owner.token },
			);
			const seen = (body as { result: Record<string, unknown> }).result;
			if (seen.connected && seen.protocol != null) break;
			await Bun.sleep(20);
		}

		const plan = await expectOk("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch"), entrypoint: "Batch" },
			},
		});
		expect(plan.requires_confirmation).toBe(true);
		expect(typeof plan.plan_token).toBe("string");
		expect((plan.plan as Record<string, unknown>).device_count).toBe(1);

		const deployed = await expectOk("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch"), entrypoint: "Batch" },
			},
			confirm: true,
			plan_token: plan.plan_token,
		});
		expect(deployed.status).toBe("success");
		const versions = deployed.versions as { device_id: string }[];
		expect(versions[0]?.device_id).toBe("dev");
	});

	test("rejects a batch above the device cap and above the aggregate byte cap", async () => {
		const many = Object.fromEntries(
			Array.from({ length: 101 }, (_, i) => [
				`bulk-${i}`,
				{ script: deviceScriptSource("Bulk"), entrypoint: "Bulk" },
			]),
		);
		const tooManyRes = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_deploy_batch", {
				projectId: "catalog",
				devices: many,
				dry_run: true,
			}),
			headers: MCP_HEADERS,
		});
		const tooMany = (
			tooManyRes.body as {
				result?: { isError: boolean; content: { text: string }[] };
			}
		).result;
		expect(tooMany?.isError).toBe(true);
		expect(tooMany?.content[0]?.text ?? "").toContain("limited to 100");

		const big = `//${"x".repeat(900_000)}`;
		const heavy = Object.fromEntries(
			Array.from({ length: 5 }, (_, i) => [
				`heavy-${i}`,
				{ script: `export class H${i} {}\n${big}`, entrypoint: `H${i}` },
			]),
		);
		const tooBig = await call("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: heavy,
			dry_run: true,
		});
		expect(tooBig.error?.code).toBe("invalid_request");
		expect(String(tooBig.error?.message)).toContain("limit is");
	});

	test("a device slug that does not exist yet is created by the batch route", async () => {
		// The REST batch route auto-creates unknown devices (documented), so the
		// batch succeeds and the project now lists the new device.
		const batchArgs = {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch2"), entrypoint: "Batch2" },
				ghost: { script: deviceScriptSource("Ghost"), entrypoint: "Ghost" },
			},
		};
		const plan = await expectOk("devicesdk_deploy_batch", batchArgs);
		const mixed = await expectOk("devicesdk_deploy_batch", {
			...batchArgs,
			confirm: true,
			plan_token: plan.plan_token,
		});
		expect(mixed.status).toBe("success");
		const devices = await srv.get("/v1/projects/catalog/devices", {
			token: owner.token,
		});
		const items = (
			devices.body as { result: { items: { device_id: string }[] } }
		).result.items;
		expect(items.some((d) => d.device_id === "ghost")).toBe(true);
	});
});

describe("device_token_rotate", () => {
	async function rotateViaRest(deviceSlug: string): Promise<string> {
		const res = await srv.post(
			`/v1/projects/catalog/devices/${deviceSlug}/token`,
			{ token: owner.token },
		);
		expect(res.status).toBe(200);
		return (res.body as { result: { token: string } }).result.token;
	}

	test("plans first, needs admin, returns the token once and invalidates the old one", async () => {
		const plan = await expectOk("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "fresh",
		});
		expect(plan.requires_confirmation).toBe(true);

		const missing = await call("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "missing-device",
		});
		expect(missing.error?.code).toBe("not_found");

		const writer = await makeToken(["read", "write"]);
		const denied = await call(
			"devicesdk_device_token_rotate",
			{ projectId: "catalog", deviceId: "fresh", confirm: true },
			writer,
		);
		expect(denied.error?.code).toBe("insufficient_scope");
		expect(denied.error?.details?.required).toEqual(["admin"]);

		// First credential (REST), connected; the MCP rotation must cut it.
		const first = await rotateViaRest("rotate-dev");
		const sim = await srv.connectDevice(first, "catalog", "rotate-dev");

		const rotatePlan = await expectOk("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "rotate-dev",
		});
		expect(typeof rotatePlan.plan_token).toBe("string");

		const rotated = await expectOk("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "rotate-dev",
			confirm: true,
			plan_token: rotatePlan.plan_token,
		});
		expect(typeof rotated.token).toBe("string");
		expect(rotated.token_shown_once).toBe(true);
		expect(rotated.scopes).toEqual(["device"]);

		const deadline = Date.now() + 3000;
		while (!sim.closed && Date.now() < deadline) await Bun.sleep(25);
		expect(sim.closed).toBe(true);

		// The old credential no longer opens a socket; the new one does.
		await expect(
			srv.connectDevice(first, "catalog", "rotate-dev"),
		).rejects.toBeDefined();
		const fresh = await srv.connectDevice(
			String(rotated.token),
			"catalog",
			"rotate-dev",
		);
		expect(fresh.closed).toBe(false);
		await fresh.close();
	});
});

describe("script reads and untrusted-data markers", () => {
	test("get_script_version caps at 64k, pages with offset and marks the script untrusted", async () => {
		await srv.post("/v1/projects/catalog/devices", {
			token: owner.token,
			body: { device_id: "big", name: "Big" },
		});
		const bigScript = `export class Big {}\n//${"x".repeat(70_000)}`;
		const upload = await srv.put("/v1/projects/catalog/devices/big/script", {
			token: owner.token,
			body: { script: bigScript, entrypoint: "Big" },
		});
		expect(upload.status).toBe(201);

		const first = await expectOk("devicesdk_get_script_version", {
			projectId: "catalog",
			deviceId: "big",
		});
		expect(first.truncated).toBe(true);
		expect(first.content_trust).toBe("untrusted");
		expect((first.script as string).length).toBe(64_000);
		expect(Number(first.characters)).toBeGreaterThan(64_000);

		const second = await expectOk("devicesdk_get_script_version", {
			projectId: "catalog",
			deviceId: "big",
			offset: 64_000,
		});
		expect(second.offset).toBe(64_000);
		expect(second.truncated).toBe(false);
		expect((second.script as string).length).toBe(
			Number(second.characters) - 64_000,
		);
	});

	test("logs, entities and diagnostics label device data as untrusted", async () => {
		const logs = await expectOk("devicesdk_device_logs", {
			projectId: "catalog",
			deviceId: "dev",
		});
		expect(logs.content_trust).toBe("untrusted");
		expect(logs.untrusted_fields).toContain("logs[].message");

		const entities = await expectOk("devicesdk_get_entities", {
			projectId: "catalog",
			deviceId: "dev",
		});
		expect(entities.content_trust).toBe("untrusted");
		expect(entities.untrusted_fields).toContain("entities");

		const state = await expectOk("devicesdk_device_state", {
			projectId: "catalog",
			deviceId: "dev",
		});
		expect(state.content_trust).toBe("untrusted");
		expect(state.untrusted_fields).toContain("states[].value");
		expect(Array.isArray(state.states)).toBe(true);
	});
});

describe("diagnostics", () => {
	test("aggregates status/errors/metrics and reports handshake telemetry", async () => {
		const diag = await expectOk("devicesdk_diagnostics", {
			projectId: "catalog",
			deviceId: "dev",
		});
		const status = diag.status as Record<string, unknown>;
		expect(typeof status.connected).toBe("boolean");
		expect(Array.isArray(diag.capabilities)).toBe(true);
		expect(Array.isArray(diag.recent_errors)).toBe(true);
		expect(diag.telemetry).toEqual({
			heap_free_bytes: null,
			largest_free_block_bytes: null,
			rssi_dbm: null,
			uptime_seconds: null,
			reset_reason: null,
			queue_depth: null,
		});
		expect(String(diag.telemetry_note)).not.toContain("F4");
		expect(diag.untrusted_fields).toContain("telemetry");
		expect(Array.isArray(diag.warnings)).toBe(true);
		expect(diag.content_trust).toBe("untrusted");
		expect(diag.untrusted_fields).toContain("recent_errors[].message");
		expect(diag.read_units).toBe(5);
		expect(Array.isArray(diag.recent_warnings)).toBe(true);

		// No credentials in any read output: no token field and no 32+ hex blob.
		const text = JSON.stringify(diag);
		expect(text).not.toMatch(/"token"\s*:/);
		expect(text).not.toMatch(/[a-f0-9]{32}/);

		// A handshake with telemetry fills the diagnostics object (the values
		// are device-supplied and mapped one-to-one, uptime in seconds).
		device?.sendConnected({
			telemetry: {
				uptime_ms: 6500,
				free_heap_bytes: 40000,
				largest_free_block_bytes: 30000,
				rssi_dbm: -60,
				reset_reason: "power_on",
			},
		});
		await Bun.sleep(100);
		const withTel = await expectOk("devicesdk_diagnostics", {
			projectId: "catalog",
			deviceId: "dev",
		});
		expect(withTel.telemetry).toEqual({
			heap_free_bytes: 40000,
			largest_free_block_bytes: 30000,
			rssi_dbm: -60,
			uptime_seconds: 6,
			reset_reason: "power_on",
			queue_depth: null,
		});
	});

	test("a brand-new device has current_script null and an empty script read", async () => {
		const diag = await expectOk("devicesdk_diagnostics", {
			projectId: "catalog",
			deviceId: "fresh",
		});
		expect(diag.current_script).toBeNull();
		expect(diag.capabilities).toEqual([]);

		const script = await expectOk("devicesdk_get_script_version", {
			projectId: "catalog",
			deviceId: "fresh",
		});
		expect(script.version_id).toBeNull();
		expect(script.script).toBeNull();
		expect(script.truncated).toBe(false);
		const text = JSON.stringify(script);
		expect(text).not.toMatch(/"token"\s*:/);

		// The REST route behind the mapping carries a stable code (pinned
		// here, not matched by message text).
		const rest = await srv.get("/v1/projects/catalog/devices/fresh/script", {
			token: owner.token,
		});
		expect(rest.status).toBe(404);
		expect((rest.body as { code?: string }).code).toBe("no_script_uploaded");
	});

	test("script paging never splits a surrogate pair", async () => {
		await srv.post("/v1/projects/catalog/devices", {
			token: owner.token,
			body: { device_id: "emoji", name: "Emoji" },
		});
		// Put an emoji (two code units) exactly across the 64,000 boundary.
		const script = `export class Emoji {}\n//${"x".repeat(63_975)}😀${"y".repeat(5000)}`;
		await srv.put("/v1/projects/catalog/devices/emoji/script", {
			token: owner.token,
			body: { script, entrypoint: "Emoji" },
		});
		const first = await expectOk("devicesdk_get_script_version", {
			projectId: "catalog",
			deviceId: "emoji",
		});
		const second = await expectOk("devicesdk_get_script_version", {
			projectId: "catalog",
			deviceId: "emoji",
			offset: 64_000,
		});
		expect(first.script as string).not.toMatch(/[\uD800-\uDBFF]$/);
		expect(second.script as string).not.toMatch(/^[\uDC00-\uDFFF]/);
	});
});
