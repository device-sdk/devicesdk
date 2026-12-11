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
		expect(dup.error?.retryable).toBe(true);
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

		const deleted = await expectOk("devicesdk_update_project", {
			projectId: "to-delete",
			action: "delete",
			confirm: true,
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
		});
		expect(deleted.deleted).toBe(true);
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

		const plan = await expectOk("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch"), entrypoint: "Batch" },
			},
		});
		expect(plan.requires_confirmation).toBe(true);
		expect((plan.plan as Record<string, unknown>).device_count).toBe(1);

		device = await srv.connectDevice(owner.token, "catalog", "dev");
		device.startAutoAck();
		device.sendConnected();

		const deployed = await expectOk("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch"), entrypoint: "Batch" },
			},
			confirm: true,
		});
		expect(deployed.status).toBe("success");
		const versions = deployed.versions as { device_id: string }[];
		expect(versions[0]?.device_id).toBe("dev");
	});

	test("a device slug that does not exist yet is created by the batch route", async () => {
		// The REST batch route auto-creates unknown devices (documented), so the
		// batch succeeds and the project now lists the new device.
		const mixed = await expectOk("devicesdk_deploy_batch", {
			projectId: "catalog",
			devices: {
				dev: { script: deviceScriptSource("Batch2"), entrypoint: "Batch2" },
				ghost: { script: deviceScriptSource("Ghost"), entrypoint: "Ghost" },
			},
			confirm: true,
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
	test("needs confirm, returns the token once and closes the socket", async () => {
		const plan = await expectOk("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "dev",
		});
		expect(plan.requires_confirmation).toBe(true);

		const rotated = await expectOk("devicesdk_device_token_rotate", {
			projectId: "catalog",
			deviceId: "dev",
			confirm: true,
		});
		expect(typeof rotated.token).toBe("string");
		expect(rotated.token_shown_once).toBe(true);
		expect(rotated.scopes).toEqual(["device"]);

		// Rotation closes the live device socket.
		const deadline = Date.now() + 3000;
		while (!device?.closed && Date.now() < deadline) await Bun.sleep(25);
		expect(device?.closed).toBe(true);
	});
});

describe("diagnostics", () => {
	test("aggregates status/errors/metrics and marks telemetry as F4", async () => {
		const diag = await expectOk("devicesdk_diagnostics", {
			projectId: "catalog",
			deviceId: "dev",
		});
		const status = diag.status as Record<string, unknown>;
		expect(status.connected).toBe(false);
		expect(Array.isArray(diag.capabilities)).toBe(true);
		expect(Array.isArray(diag.recent_errors)).toBe(true);
		expect(diag.telemetry).toEqual({
			heap_free_bytes: null,
			rssi_dbm: null,
			uptime_seconds: null,
			reset_reason: null,
			queue_depth: null,
		});
		expect(String(diag.telemetry_note)).toContain("F4");
		expect(diag.warnings).toContain(
			"Device is not connected; commands will fail with device_offline.",
		);
	});
});
