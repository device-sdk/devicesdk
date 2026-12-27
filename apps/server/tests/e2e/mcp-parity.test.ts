import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	TOOL_EXTRA_ROUTES,
	TOOL_ROUTES,
	type ToolName,
} from "../../src/mcp/catalog";
import { TOOL_OUTPUT_SCHEMAS } from "../../src/mcp/contracts";
import { TestServer } from "../harness";

const HEADERS = { accept: "application/json, text/event-stream" };
const DEVICE = { projectId: "proj", deviceId: "dev" };
const SCRIPT = `
export class Lamp {
	constructor(ctx, env) { this.env = env; }
	async add(a, b) { return a + b; }
	async boom() { throw new Error("lamp is broken"); }
	async hook(event) { return event; }
}
`;

interface Outcome {
	isError: boolean;
	result: Record<string, unknown>;
	error: { code: string; message: string; hint: string; retryable: boolean };
}

let hook: ReturnType<typeof Bun.serve>;
const alerts: string[] = [];
let srv: TestServer;
let token: string;

beforeAll(async () => {
	hook = Bun.serve({
		port: 0,
		fetch: async (req) => {
			alerts.push(await req.text());
			return new Response("ok");
		},
	});
	srv = await TestServer.start({
		ALERT_WEBHOOK_URL: `${hook.url}alert`,
		MCP_RATE_LIMIT_ADMIN_PER_MIN: "0",
	});
	token = (await srv.scaffold()).auth.token;
});
afterAll(async () => {
	await srv.stop();
	await hook.stop(true);
});

async function rpc(method: string, params: unknown, as = token) {
	const res = await srv.post("/mcp", {
		token: as,
		headers: HEADERS,
		body: { jsonrpc: "2.0", id: 1, method, params },
	});
	return (res.body as { result: Record<string, unknown> }).result;
}

/** Calls a tool and checks its result against the schema it declares. */
async function tool(
	name: ToolName,
	args: Record<string, unknown> = {},
	as = token,
): Promise<Outcome> {
	const raw = (await rpc("tools/call", { name, arguments: args }, as)) as {
		isError?: boolean;
		structuredContent: unknown;
	};
	if (!raw.isError) {
		const parsed = TOOL_OUTPUT_SCHEMAS[name].safeParse(raw.structuredContent);
		expect({ name, issues: parsed.error?.issues }).toEqual({
			name,
			issues: undefined,
		});
	}
	return {
		isError: raw.isError === true,
		...(raw.structuredContent as Omit<Outcome, "isError">),
	};
}

/** Plans, checks that nothing ran yet, and confirms. */
async function confirmed(name: ToolName, args: Record<string, unknown>) {
	const refused = await tool(name, { ...args, confirm: true });
	expect(refused.error.code).toBe("plan_token_required");
	const plan = await tool(name, args);
	expect(plan.result).toMatchObject({
		requires_confirmation: true,
		executed: false,
	});
	const done = await tool(name, {
		...args,
		confirm: true,
		plan_token: plan.result.plan_token,
	});
	return { plan: plan.result, done };
}

async function scopedToken(...scopes: string[]): Promise<string> {
	const res = await srv.post("/v1/tokens", { token, body: { scopes } });
	return (res.body as { result: { token: string } }).result.token;
}

describe("script tools", () => {
	test("check_script reports the line and stores nothing", async () => {
		const bad = await tool("devicesdk_check_script", {
			...DEVICE,
			script: "export class A {\n  x( {\n}",
		});
		expect((bad.result.errors as { line: number }[])[0]?.line).toBeGreaterThan(
			1,
		);
		const good = await tool("devicesdk_check_script", {
			...DEVICE,
			script: SCRIPT,
		});
		expect(good.result.errors).toEqual([]);
		const versions = await tool("devicesdk_list_versions", DEVICE);
		expect(versions.result).toHaveLength(0);
	});

	test("call_method returns the value, or the error of the script", async () => {
		const early = await tool("devicesdk_call_method", {
			...DEVICE,
			method: "add",
		});
		expect(early.error).toMatchObject({
			code: "invalid_request",
			retryable: false,
			hint: "Deploy one with `devicesdk deploy`.",
		});
		await srv.put("/v1/projects/proj/devices/dev/script", {
			token,
			body: { script: SCRIPT },
		});

		const sum = await tool("devicesdk_call_method", {
			...DEVICE,
			method: "add",
			args: [2, 3],
		});
		expect(sum.result).toMatchObject({ value: 5, content_trust: "untrusted" });

		const boom = await tool("devicesdk_call_method", {
			...DEVICE,
			method: "boom",
		});
		expect(boom.error.code).toBe("script_error");
		expect(boom.error.message).toContain("lamp is broken");

		const missing = await tool("devicesdk_call_method", {
			...DEVICE,
			method: "nope",
		});
		expect(missing.error.code).toBe("not_found");

		const reader = await scopedToken("read");
		const denied = await tool(
			"devicesdk_call_method",
			{ ...DEVICE, method: "add" },
			reader,
		);
		expect(denied.error.code).toBe("insufficient_scope");
	});
});

describe("device tools", () => {
	test("entities can be replaced and read back", async () => {
		const entity = {
			entity_id: "lamp",
			type: "switch",
			name: "Lamp",
			source: "user",
		};
		const set = await tool("devicesdk_set_entities", {
			...DEVICE,
			entities: [entity],
		});
		expect(set.result.count).toBe(1);
		const read = await tool("devicesdk_get_entities", DEVICE);
		expect(read.result.entities).toMatchObject([entity]);

		const number = {
			...entity,
			type: "number",
			method: "setTarget",
			min: -5,
			max: 30,
			step: 0.5,
		};
		await tool("devicesdk_set_entities", { ...DEVICE, entities: [number] });
		const numbers = await tool("devicesdk_get_entities", DEVICE);
		expect(numbers.result.entities).toEqual([number]);
		const refused = await rpc("tools/call", {
			name: "devicesdk_set_entities",
			arguments: {
				...DEVICE,
				entities: [{ ...number, min: 200, max: undefined }],
			},
		});
		expect(JSON.stringify(refused)).toContain("min must be lower than max");
	});

	test("webhooks: create, use, list and delete", async () => {
		const created = await tool("devicesdk_create_webhook", {
			...DEVICE,
			method: "hook",
		});
		expect(created.result.secret).toMatch(/^[a-f0-9]{64}$/);
		const id = created.result.id as string;

		const listed = await tool("devicesdk_list_webhooks", DEVICE);
		expect(listed.result.webhooks).toMatchObject([{ id, method: "hook" }]);
		expect(JSON.stringify(listed.result)).not.toContain(
			created.result.secret as string,
		);

		const { done } = await confirmed("devicesdk_delete_webhook", {
			...DEVICE,
			webhookId: id,
		});
		expect(done.result).toEqual({ deleted: true, id });
		const after = await tool("devicesdk_list_webhooks", DEVICE);
		expect(after.result.webhooks).toEqual([]);
	});

	test("a project is shared, listed and no longer shared", async () => {
		const { user } = await srv.register();
		const shared = await tool("devicesdk_share_project", {
			projectId: "proj",
			email: user.email,
			role: "edit",
		});
		expect(shared.result).toMatchObject({ user_id: user.id, role: "edit" });
		const people = await tool("devicesdk_list_members", { projectId: "proj" });
		expect(people.result.members).toMatchObject([
			{ role: "owner" },
			{ email: user.email, role: "edit" },
		]);
		const { done } = await confirmed("devicesdk_remove_member", {
			projectId: "proj",
			userId: user.id,
		});
		expect(done.result).toEqual({ deleted: true, user_id: user.id });
	});

	test("update_device mutes the alerts", async () => {
		await tool("devicesdk_update_device", { ...DEVICE, alertsMuted: true });
		const device = await srv.get("/v1/projects/proj/devices/dev", { token });
		expect(device.body).toMatchObject({ result: { alerts_muted: true } });
	});

	test("wifi_setup explains why there is no network yet", async () => {
		const setup = await tool("devicesdk_wifi_setup", DEVICE);
		expect(setup.error).toMatchObject({
			code: "not_found",
			message: "Flash this device again to give it a Wi-Fi setup network.",
		});
	});

	test("project OTA plans per device and reports why one is skipped", async () => {
		const status = await tool("devicesdk_project_ota_status", {
			projectId: "proj",
		});
		expect(status.result.devices).toMatchObject([{ device_id: "dev" }]);

		const { plan, done } = await confirmed("devicesdk_project_ota", {
			projectId: "proj",
		});
		expect(plan.validation).toMatchObject({ will_update: [] });
		expect(done.result).toMatchObject({
			sent: 0,
			devices: [{ device_id: "dev", sent: false }],
		});

		const missing = await tool("devicesdk_project_ota", {
			projectId: "nope",
		});
		expect(missing.error.code).toBe("not_found");
	});

	test("device_token_revoke leaves the device without a credential", async () => {
		await srv.post("/v1/projects/proj/devices/dev/token", { token });
		const { done } = await confirmed("devicesdk_device_token_revoke", DEVICE);
		expect(done.result).toEqual({ revoked: true });
	});
});

describe("account tools", () => {
	test("tokens: create, use, list and revoke", async () => {
		const { plan, done } = await confirmed("devicesdk_create_token", {
			description: "agent",
			scopes: ["read"],
		});
		expect(JSON.stringify(plan)).toContain("read");
		const value = done.result.token as string;
		const tokenId = done.result.id as string;
		expect((await tool("devicesdk_whoami", {}, value)).isError).toBe(false);

		const listed = await tool("devicesdk_list_tokens");
		expect(listed.result.items).toContainEqual(
			expect.objectContaining({ id: tokenId, last_four: value.slice(-4) }),
		);
		expect(listed.result.cli_tokens).toEqual([]);
		expect(JSON.stringify(listed.result)).not.toContain(value);

		const revoke = await confirmed("devicesdk_revoke_token", { tokenId });
		expect(revoke.plan.plan).toMatchObject({
			token: { description: "agent", scopes: ["read"] },
		});
		expect(revoke.done.result).toEqual({ revoked: true, id: tokenId });
		expect((await srv.get("/v1/user/me", { token: value })).status).toBe(401);

		const again = await tool("devicesdk_revoke_token", { tokenId });
		expect(again.error.code).toBe("not_found");
	});

	test("a write token cannot manage tokens or webhooks", async () => {
		const writer = await scopedToken("read", "write");
		for (const [name, args] of [
			["devicesdk_list_tokens", {}],
			["devicesdk_create_token", { scopes: ["admin"] }],
			["devicesdk_create_webhook", { ...DEVICE, method: "hook" }],
			["devicesdk_device_token_revoke", DEVICE],
		] as const) {
			const denied = await tool(name, args, writer);
			expect({ name, code: denied.error?.code }).toEqual({
				name,
				code: "insufficient_scope",
			});
		}
	});

	test("test_alert delivers to the configured target", async () => {
		const sent = await tool("devicesdk_test_alert");
		expect(sent.result.deliveries).toMatchObject([
			{ target: "webhook", ok: true },
		]);
		expect(alerts.some((body) => body.includes("test"))).toBe(true);
	});
});

test("every admin and OTA read answers within its own contract", async () => {
	for (const [name, args] of [
		["devicesdk_ota_keys", {}],
		["devicesdk_ota_releases", {}],
		["devicesdk_ota_trust", {}],
		["devicesdk_backup_list", {}],
		["devicesdk_device_ota_status", DEVICE],
	] as const) {
		const read = await tool(name, args);
		expect({ name, isError: read.isError, error: read.error }).toEqual({
			name,
			isError: false,
			error: undefined as never,
		});
	}
});

test("tls_status says that a server without TLS has no certificate", async () => {
	const status = await tool("devicesdk_tls_status");
	expect(status.error).toMatchObject({ code: "not_found", retryable: false });
	expect(status.error.message).toContain("no TLS certificate");
});

/** Fields of the REST API that a tool leaves out on purpose. */
const LEFT_OUT = new Set([
	// Secrets must not pass through an agent.
	"devicesdk_backup_create passphrase",
	// diagnostics reads a fixed summary; the logs tool has the options.
	"devicesdk_diagnostics cursor",
	"devicesdk_diagnostics limit",
	"devicesdk_diagnostics level",
	// The plan reads the token list; it does not page through it.
	"devicesdk_revoke_token page",
	"devicesdk_revoke_token per_page",
]);

test("tools accept every query and body field of their routes", async () => {
	const spec = (await srv.get("/openapi.json", {})).body as {
		paths: Record<
			string,
			Record<
				string,
				{
					parameters?: { in: string; name: string }[];
					requestBody?: {
						content?: Record<
							string,
							{ schema?: { properties?: Record<string, unknown> } }
						>;
					};
				}
			>
		>;
	};
	const { tools } = (await rpc("tools/list", {})) as unknown as {
		tools: { name: ToolName; inputSchema: { properties?: object } }[];
	};
	// per_page = perPage, device_ids = deviceIds, project_slug = projectSlug
	const plain = (name: string) => name.toLowerCase().replaceAll("_", "");
	const missing: string[] = [];
	let checked = 0;
	for (const { name, inputSchema } of tools) {
		const args = Object.keys(inputSchema.properties ?? {}).map(plain);
		const primary = TOOL_ROUTES[name];
		const extra: readonly { method: string; path: string }[] =
			TOOL_EXTRA_ROUTES[name as keyof typeof TOOL_EXTRA_ROUTES] ?? [];
		for (const route of "path" in primary ? [primary, ...extra] : extra) {
			const operation =
				spec.paths[route.path.replace(/:(\w+)/g, "{$1}")]?.[
					route.method.toLowerCase()
				];
			expect({ name, path: route.path, known: Boolean(operation) }).toEqual({
				name,
				path: route.path,
				known: true,
			});
			const fields = [
				...(operation?.parameters ?? [])
					.filter((parameter) => parameter.in === "query")
					.map((parameter) => parameter.name),
				...Object.keys(
					operation?.requestBody?.content?.["application/json"]?.schema
						?.properties ?? {},
				),
			];
			for (const field of fields) {
				checked++;
				if (!args.includes(plain(field)) && !LEFT_OUT.has(`${name} ${field}`)) {
					missing.push(`${name} ${field}`);
				}
			}
		}
	}
	expect(checked).toBeGreaterThan(40);
	expect(missing).toEqual([]);
});
