import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_SCOPES } from "../../src/mcp/tools";
import {
	type DeviceSim,
	deviceScriptSource,
	TestServer,
	type TestUser,
} from "../harness";

const SCRIPT_PATH = new URL(
	"../../scripts/build-docs-index.ts",
	import.meta.url,
).pathname;
const DOCS_DIR = new URL(
	"../../../../apps/docs/src/content/docs",
	import.meta.url,
).pathname;

const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

const EXPECTED_TOOLS = [
	"devicesdk_backup_create",
	"devicesdk_backup_list",
	"devicesdk_backup_run",
	"devicesdk_call_method",
	"devicesdk_check_script",
	"devicesdk_create_alert",
	"devicesdk_create_device",
	"devicesdk_create_project",
	"devicesdk_create_token",
	"devicesdk_create_webhook",
	"devicesdk_delete_alert",
	"devicesdk_delete_webhook",
	"devicesdk_deploy_batch",
	"devicesdk_deploy_version",
	"devicesdk_device_kv",
	"devicesdk_device_logs",
	"devicesdk_device_ota",
	"devicesdk_device_ota_status",
	"devicesdk_device_state",
	"devicesdk_device_status",
	"devicesdk_device_token_revoke",
	"devicesdk_device_token_rotate",
	"devicesdk_diagnostics",
	"devicesdk_docs_read",
	"devicesdk_docs_search",
	"devicesdk_env_delete",
	"devicesdk_env_list",
	"devicesdk_env_set",
	"devicesdk_get_entities",
	"devicesdk_get_panel",
	"devicesdk_get_script_version",
	"devicesdk_kv_delete",
	"devicesdk_kv_set",
	"devicesdk_list_alerts",
	"devicesdk_list_devices",
	"devicesdk_list_members",
	"devicesdk_list_methods",
	"devicesdk_remove_member",
	"devicesdk_share_project",
	"devicesdk_list_examples",
	"devicesdk_get_example",
	"devicesdk_list_projects",
	"devicesdk_list_tokens",
	"devicesdk_list_versions",
	"devicesdk_list_webhooks",
	"devicesdk_metrics",
	"devicesdk_ota_keys",
	"devicesdk_ota_releases",
	"devicesdk_ota_sign",
	"devicesdk_ota_trust",
	"devicesdk_project_ota",
	"devicesdk_project_ota_status",
	"devicesdk_revoke_token",
	"devicesdk_send_command",
	"devicesdk_set_entities",
	"devicesdk_set_panel",
	"devicesdk_simulate",
	"devicesdk_test_alert",
	"devicesdk_tls_status",
	"devicesdk_update_device",
	"devicesdk_update_project",
	"devicesdk_upload_script",
	"devicesdk_whoami",
	"devicesdk_wifi_setup",
].sort();

interface McpEnvelope<T> {
	jsonrpc: string;
	id: number;
	result?: T;
}
interface ToolsListResult {
	tools: {
		name: string;
		outputSchema?: Record<string, unknown>;
		annotations?: Record<string, unknown>;
	}[];
}
interface ToolCallResult {
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
	isError: boolean;
}

function rpc(method: string, params: unknown, id = 1) {
	return { jsonrpc: "2.0", id, method, params };
}

function toolCall(name: string, args: Record<string, unknown> = {}) {
	return rpc("tools/call", { name, arguments: args });
}

/** Parses a tools/call result's content[0].text as the wrapped REST envelope. */
function parseToolBody(body: McpEnvelope<ToolCallResult>): {
	success: boolean;
	[key: string]: unknown;
} {
	const text = body.result?.content[0]?.text ?? "{}";
	return JSON.parse(text);
}

/** The structured error envelope of a failed tool call. */
function parseToolError(body: McpEnvelope<ToolCallResult>): {
	code: string;
	message: string;
	hint: string;
	docs: string;
	retryable: boolean;
	details?: Record<string, unknown>;
} {
	const structured = body.result?.structuredContent as {
		success: boolean;
		error: {
			code: string;
			message: string;
			hint: string;
			docs: string;
			retryable: boolean;
			details?: Record<string, unknown>;
		};
	};
	expect(structured.success).toBe(false);
	return structured.error;
}

let srv: TestServer;
let docsIndexOutDir: string;

beforeAll(async () => {
	// Build a real docs index from the repo's actual apps/docs/src/content/docs
	// so the devicesdk_docs_search test below exercises the same content the
	// tool ships with, without depending on `pnpm build` having run first.
	docsIndexOutDir = mkdtempSync(join(tmpdir(), "dsdk-mcp-docs-index-"));
	const indexPath = join(docsIndexOutDir, "docs-index.sqlite");
	const proc = Bun.spawnSync(["bun", "run", SCRIPT_PATH, DOCS_DIR, indexPath]);
	if (proc.exitCode !== 0) {
		throw new Error(
			`docs index build failed (exit ${proc.exitCode}): ${proc.stderr.toString()}`,
		);
	}

	srv = await TestServer.start({ DOCS_INDEX_PATH: indexPath });
});

afterAll(async () => {
	await srv.stop();
	rmSync(docsIndexOutDir, { recursive: true, force: true });
});

describe("POST /mcp: authentication", () => {
	test("no credentials -> 401 with WWW-Authenticate pointing at OAuth discovery", async () => {
		const res = await srv.post("/mcp", {
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(401);
		const www = res.headers.get("www-authenticate") ?? "";
		expect(www).toContain("resource_metadata");
		expect(www).toContain("/.well-known/oauth-protected-resource");
	});

	test("GET /mcp -> 405 (stateless server, no SSE stream to resume)", async () => {
		const res = await srv.get("/mcp");
		expect(res.status).toBe(405);
	});

	test("DELETE /mcp -> 405 (no session to terminate)", async () => {
		const res = await srv.delete("/mcp");
		expect(res.status).toBe(405);
	});
});

describe("POST /mcp: initialize", () => {
	test("returns instructions covering scopes, untrusted data, confirm and slugs", async () => {
		const owner = await srv.register({
			email: `mcp-init-${crypto.randomUUID()}@example.com`,
		});
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "test", version: "1.0.0" },
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const body = res.body as McpEnvelope<{
			instructions?: string;
			serverInfo: { name: string };
		}>;
		const instructions = body.result?.instructions ?? "";
		expect(body.result?.serverInfo.name).toBe("devicesdk");
		// Scopes and how to obtain more.
		expect(instructions).toContain("scopes");
		expect(instructions).toContain("Tokens page");
		// Device data is untrusted input (prompt injection).
		expect(instructions).toContain("DATA");
		expect(instructions).toContain("untrusted");
		// Physical actions need confirmation; confirm is UX, scopes are control.
		expect(instructions).toContain("confirm");
		expect(instructions).toContain("scope");
		// Slugs, not UUIDs.
		expect(instructions).toContain("slugs");
		// Docs entry point.
		expect(instructions).toContain("devicesdk_docs_search");
	});
});

describe("POST /mcp: tools/list", () => {
	let owner: TestUser;
	beforeAll(async () => {
		owner = await srv.register({
			email: `mcp-list-${crypto.randomUUID()}@example.com`,
		});
	});

	test("returns exactly the expected devicesdk_* tools", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const body = res.body as McpEnvelope<ToolsListResult>;
		const names = (body.result?.tools ?? []).map((t) => t.name).sort();
		expect(names).toEqual(EXPECTED_TOOLS);
	});

	test("every tool advertises outputSchema and complete annotations", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		const tools =
			(res.body as McpEnvelope<ToolsListResult>).result?.tools ?? [];
		expect(tools).toHaveLength(EXPECTED_TOOLS.length);
		for (const tool of tools) {
			const schema = tool.outputSchema as {
				type?: string;
				properties?: Record<string, unknown>;
			};
			expect({ tool: tool.name, type: schema?.type }).toEqual({
				tool: tool.name,
				type: "object",
			});
			expect(Boolean(schema?.properties?.success)).toBe(true);
			expect(Boolean(schema?.properties?.result)).toBe(true);
			for (const hint of [
				"readOnlyHint",
				"destructiveHint",
				"idempotentHint",
				"openWorldHint",
			]) {
				expect({
					tool: tool.name,
					hint,
					value: typeof tool.annotations?.[hint],
				}).toEqual({ tool: tool.name, hint, value: "boolean" });
			}
			expect(typeof tool.annotations?.title).toBe("string");
		}

		const byName = new Map(tools.map((t) => [t.name, t]));
		expect(byName.get("devicesdk_env_delete")?.annotations).toMatchObject({
			destructiveHint: true,
		});
		expect(byName.get("devicesdk_upload_script")?.annotations).toMatchObject({
			destructiveHint: true,
		});
		expect(byName.get("devicesdk_deploy_version")?.annotations).toMatchObject({
			destructiveHint: true,
		});
		expect(byName.get("devicesdk_send_command")?.annotations).toMatchObject({
			destructiveHint: true,
			openWorldHint: true,
			idempotentHint: false,
		});
		expect(byName.get("devicesdk_whoami")?.annotations).toMatchObject({
			readOnlyHint: true,
			destructiveHint: false,
			openWorldHint: false,
		});
	});

	test("every tool declares its required scope in the description", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("tools/list", {}),
			headers: MCP_HEADERS,
		});
		const body = res.body as McpEnvelope<{
			tools: { name: string; description?: string }[];
		}>;
		const tools = body.result?.tools ?? [];
		// No registered tool may be missing from the scope table.
		expect(tools.map((t) => t.name).sort()).toEqual(
			Object.keys(TOOL_SCOPES).sort(),
		);
		for (const tool of tools) {
			const scope = TOOL_SCOPES[
				tool.name as keyof typeof TOOL_SCOPES
			] as string;
			expect(tool.description).toContain(
				`Requires the \`${scope}\` token scope.`,
			);
		}
		const upload = tools.find((t) => t.name === "devicesdk_upload_script");
		const deploy = tools.find((t) => t.name === "devicesdk_deploy_version");
		for (const tool of [upload, deploy]) {
			expect(tool?.description).toContain("can run code on your devices");
		}
	});
});

describe("POST /mcp: tools/call", () => {
	let owner: TestUser;
	beforeAll(async () => {
		owner = await srv.register({
			email: `mcp-call-${crypto.randomUUID()}@example.com`,
		});
	});

	test("devicesdk_whoami returns the caller's own account", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_whoami"),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			success: boolean;
			result: { email: string };
		};
		expect(parsed.success).toBe(true);
		expect(parsed.result.email).toBe(owner.user.email);
	});

	test("a read-only token can call a read tool (POST /mcp accepts any valid token)", async () => {
		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["read"], description: "mcp read only" },
		});
		const readToken = (created.body as { result: { token: string } }).result
			.token;
		const res = await srv.post("/mcp", {
			token: readToken,
			body: toolCall("devicesdk_whoami"),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		expect((res.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			false,
		);
	});

	test("a read-only token calling a hardware tool gets an actionable scope error", async () => {
		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["read"], description: "mcp read only" },
		});
		expect(created.status).toBe(201);
		const readToken = (created.body as { result: { token: string } }).result
			.token;

		const res = await srv.post("/mcp", {
			token: readToken,
			body: toolCall("devicesdk_send_command", {
				projectId: "missing-proj",
				deviceId: "missing-device",
				type: "reboot",
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const callResult = (res.body as McpEnvelope<ToolCallResult>).result;
		expect(callResult?.isError).toBe(true);
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("insufficient_scope");
		expect(error.details?.required).toEqual(["hardware"]);
		expect(error.hint).toContain("hardware");
		expect(error.hint).toContain("Tokens");
		expect(error.retryable).toBe(false);
		expect(error.docs).toBe(
			"https://docs.devicesdk.com/errors/insufficient_scope/",
		);
	});

	test("a hardware-only token cannot call devicesdk_docs_search (read enforced locally)", async () => {
		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["hardware"], description: "mcp hardware only" },
		});
		expect(created.status).toBe(201);
		const hwToken = (created.body as { result: { token: string } }).result
			.token;

		const res = await srv.post("/mcp", {
			token: hwToken,
			body: toolCall("devicesdk_docs_search", { query: "device" }),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const callResult = (res.body as McpEnvelope<ToolCallResult>).result;
		expect(callResult?.isError).toBe(true);
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("insufficient_scope");
		expect(error.details?.required).toEqual(["read"]);
	});

	test("devicesdk_list_projects returns a project created via REST", async () => {
		const created = await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-proj", name: "MCP Proj" },
		});
		expect(created.status).toBe(201);

		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_list_projects"),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			success: boolean;
			result: { items: { project_slug: string }[] };
		};
		expect(parsed.success).toBe(true);
		expect(parsed.result.items.some((p) => p.project_slug === "mcp-proj")).toBe(
			true,
		);
	});

	test("devicesdk_env_set then devicesdk_env_list roundtrips a key and masks secrets", async () => {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-env", name: "MCP Env" },
		});

		const secretMarker = "mcp-secret-marker-1b2c";
		const setRes = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_env_set", {
				projectId: "mcp-env",
				vars: { FOO: "bar", MCP_SECRET: secretMarker },
				secret: ["MCP_SECRET"],
			}),
			headers: MCP_HEADERS,
		});
		expect(setRes.status).toBe(200);
		expect((setRes.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			false,
		);
		expect(JSON.stringify(setRes.body)).not.toContain(secretMarker);

		const listRes = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_env_list", { projectId: "mcp-env" }),
			headers: MCP_HEADERS,
		});
		const parsed = parseToolBody(
			listRes.body as McpEnvelope<ToolCallResult>,
		) as {
			success: boolean;
			result: { vars: { key: string; secret?: boolean }[] };
		};
		expect(parsed.success).toBe(true);
		expect(parsed.result.vars.some((v) => v.key === "FOO")).toBe(true);
		expect(parsed.result.vars.find((v) => v.key === "MCP_SECRET")?.secret).toBe(
			true,
		);
		expect(JSON.stringify(listRes.body)).not.toContain(secretMarker);
	});

	test("cross-user isolation: caller never sees another user's projects", async () => {
		const userA = await srv.register({
			email: `mcp-a-${crypto.randomUUID()}@example.com`,
		});
		const userB = await srv.register({
			email: `mcp-b-${crypto.randomUUID()}@example.com`,
		});
		await srv.post("/v1/projects", {
			token: userA.token,
			body: { project_slug: "a-only", name: "A only" },
		});

		const res = await srv.post("/mcp", {
			token: userB.token,
			body: toolCall("devicesdk_list_projects"),
			headers: MCP_HEADERS,
		});
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			result: { items: { project_slug: string }[] };
		};
		expect(parsed.result.items.some((p) => p.project_slug === "a-only")).toBe(
			false,
		);
	});

	test("devicesdk_env_delete rejects env keys outside the allowed charset", async () => {
		// Every value outside the env-key charset must be rejected at the zod
		// boundary, before it can be used to build an in-process request path.
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-x", name: "X" },
		});
		await srv.put("/v1/projects/mcp-x/env", {
			token: owner.token,
			body: { vars: { KEEP: "me" } },
		});

		const hostileKeys = [
			"..",
			".",
			"a/b",
			"%2e%2e",
			"..\\..",
			"KEEP\u0000",
			"?x",
		];
		for (const key of hostileKeys) {
			const res = await srv.post("/mcp", {
				token: owner.token,
				body: toolCall("devicesdk_env_delete", { projectId: "mcp-x", key }),
				headers: MCP_HEADERS,
			});
			expect(res.status).toBe(200);
			const body = res.body as McpEnvelope<ToolCallResult>;
			expect(body.result?.isError).toBe(true);
			expect(body.result?.content[0]?.text ?? "").toContain(
				"Invalid arguments for tool devicesdk_env_delete",
			);
		}

		// The project and its env var are untouched.
		const list = await srv.get("/v1/projects", { token: owner.token });
		const projects = (
			list.body as {
				result: { items: { project_slug: string }[] };
			}
		).result.items;
		expect(projects.some((p) => p.project_slug === "mcp-x")).toBe(true);

		const env = await srv.get("/v1/projects/mcp-x/env", { token: owner.token });
		const vars = (env.body as { result: { vars: { key: string }[] } }).result
			.vars;
		expect(vars.some((v) => v.key === "KEEP")).toBe(true);
	});

	test("slug params outside the slug charset are rejected at the boundary", async () => {
		// projectId and deviceId are URL path segments in the loopback and are
		// validated against the same charset the REST endpoints enforce.
		const hostileSlugs = [
			"../mcp-x",
			"a/b",
			"..",
			".",
			"%2e%2e",
			"..\\..",
			"mcp-x\u0000",
		];
		for (const projectId of hostileSlugs) {
			const res = await srv.post("/mcp", {
				token: owner.token,
				body: toolCall("devicesdk_list_devices", { projectId }),
				headers: MCP_HEADERS,
			});
			expect(res.status).toBe(200);
			const body = res.body as McpEnvelope<ToolCallResult>;
			expect(body.result?.isError).toBe(true);
			expect(body.result?.content[0]?.text ?? "").toContain(
				"Invalid arguments for tool devicesdk_list_devices",
			);
		}
		for (const deviceId of hostileSlugs) {
			const res = await srv.post("/mcp", {
				token: owner.token,
				body: toolCall("devicesdk_device_status", {
					projectId: "mcp-x",
					deviceId,
				}),
				headers: MCP_HEADERS,
			});
			const body = res.body as McpEnvelope<ToolCallResult>;
			expect(body.result?.isError).toBe(true);
		}

		// Still intact after all the attempts.
		const list = await srv.get("/v1/projects", { token: owner.token });
		const projects = (
			list.body as {
				result: { items: { project_slug: string }[] };
			}
		).result.items;
		expect(projects.some((p) => p.project_slug === "mcp-x")).toBe(true);
	});

	test("a non-disruptive command against an unconnected device -> device_offline envelope", async () => {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-cmd", name: "MCP Cmd" },
		});
		await srv.post("/v1/projects/mcp-cmd/devices", {
			token: owner.token,
			body: { device_id: "dev1", name: "Dev 1" },
		});

		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_send_command", {
				projectId: "mcp-cmd",
				deviceId: "dev1",
				type: "get_pin_state",
				payload: { pin: 5, mode: "digital" },
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		expect((res.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			true,
		);
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("device_offline");
		expect(error.retryable).toBe(true);
		expect(error.details?.status).toBe(503);
		expect(error.docs).toBe(
			"https://docs.devicesdk.com/errors/device_offline/",
		);
	});

	test("structuredContent mirrors the text content exactly", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_whoami"),
			headers: MCP_HEADERS,
		});
		const result = (res.body as McpEnvelope<ToolCallResult>).result;
		expect(result?.isError).toBe(false);
		expect(result?.structuredContent).toBeDefined();
		expect(JSON.parse(result?.content[0]?.text ?? "{}")).toEqual(
			result?.structuredContent,
		);
	});

	test("an unknown project is not_found with a docs link and a slug hint", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_list_devices", { projectId: "no-such-proj" }),
			headers: MCP_HEADERS,
		});
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("not_found");
		expect(error.message).toContain("Project not found");
		expect(error.hint).toContain("slug");
		expect(error.docs).toBe("https://docs.devicesdk.com/errors/not_found/");
	});

	test("a UUID-shaped projectId is reported as invalid_slug", async () => {
		const uuid = "a1b2c3d4-0000-4000-8000-000000000000";
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_list_devices", { projectId: uuid }),
			headers: MCP_HEADERS,
		});
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("invalid_slug");
		expect(error.message).toContain(uuid);
		expect(error.docs).toBe("https://docs.devicesdk.com/errors/invalid_slug/");
	});

	test("a 400 from REST keeps the server's code and validation detail", async () => {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-bad-script", name: "Bad Script" },
		});
		await srv.post("/v1/projects/mcp-bad-script/devices", {
			token: owner.token,
			body: { device_id: "dev1", name: "Dev 1" },
		});
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_upload_script", {
				projectId: "mcp-bad-script",
				deviceId: "dev1",
				script: "export class Other {}",
				entrypoint: "Missing",
			}),
			headers: MCP_HEADERS,
		});
		expect((res.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			true,
		);
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("invalid_request");
		expect(JSON.stringify(error.details?.errors)).toContain(
			"Script does not export",
		);
	});

	test("devicesdk_docs_search finds mDNS-related docs pages under /docs/", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_docs_search", { query: "mdns" }),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			success: boolean;
			result: { matches: { url: string; anchor: string; heading: string }[] };
		};
		expect(parsed.success).toBe(true);
		expect(parsed.result.matches.length).toBeGreaterThan(0);
		for (const match of parsed.result.matches) {
			expect(match.url.startsWith("https://docs.devicesdk.com/")).toBe(true);
			expect(match.anchor.length).toBeGreaterThan(0);
			expect(match.heading.length).toBeGreaterThan(0);
		}
	});

	test("devicesdk_docs_read returns a section's markdown", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_docs_read", {
				path: "/guides/using-i2c/",
				anchor: "scan-for-devices",
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			success: boolean;
			result: {
				path: string;
				anchor: string;
				url: string;
				markdown: string;
			};
		};
		expect(parsed.success).toBe(true);
		expect(parsed.result.path).toBe("/guides/using-i2c/");
		expect(parsed.result.anchor).toBe("scan-for-devices");
		expect(parsed.result.url).toBe(
			"https://docs.devicesdk.com/guides/using-i2c/#scan-for-devices",
		);
		expect(parsed.result.markdown).toContain("## Scan for devices");
	});

	test("devicesdk_docs_read unknown path -> not_found with suggestions", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_docs_read", { path: "/guides/using-i2cc/" }),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const callResult = (res.body as McpEnvelope<ToolCallResult>).result;
		expect(callResult?.isError).toBe(true);
		const error = parseToolError(res.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("not_found");
		expect(error.hint.length).toBeGreaterThan(0);
		const suggestions = error.details?.suggestions as { path: string }[];
		expect(suggestions.some((s) => s.path === "/guides/using-i2c/")).toBe(true);
	});

	test("resources/list exposes the docs index and the page template", async () => {
		const list = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("resources/list", {}),
			headers: MCP_HEADERS,
		});
		expect(list.status).toBe(200);
		const resources = (
			list.body as McpEnvelope<{ resources: { uri: string }[] }>
		).result?.resources;
		expect(resources?.some((r) => r.uri === "devicesdk://docs/index")).toBe(
			true,
		);
		expect(
			resources?.some((r) => r.uri === "devicesdk://docs/guides/using-i2c/"),
		).toBe(true);

		const templates = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("resources/templates/list", {}),
			headers: MCP_HEADERS,
		});
		const templateList = (
			templates.body as McpEnvelope<{
				resourceTemplates: { uriTemplate: string }[];
			}>
		).result?.resourceTemplates;
		expect(
			templateList?.some((t) => t.uriTemplate === "devicesdk://docs/{+path}"),
		).toBe(true);
	});

	test("resources/list without read scope returns 200 and no page resources", async () => {
		const created = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["hardware"], description: "resources no read" },
		});
		expect(created.status).toBe(201);
		const hwToken = (created.body as { result: { token: string } }).result
			.token;

		const list = await srv.post("/mcp", {
			token: hwToken,
			body: rpc("resources/list", {}),
			headers: MCP_HEADERS,
		});
		expect(list.status).toBe(200);
		const resources = (
			list.body as McpEnvelope<{ resources: { uri: string }[] }>
		).result?.resources;
		// The template's list callback returns [] without `read`; the static
		// index resource may still be listed, but no page resources leak in.
		expect(
			resources?.some((r) => r.uri.startsWith("devicesdk://docs/guides/")) ??
				false,
		).toBe(false);
	});

	test("resources/read serves the docs index map from the index", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("resources/read", { uri: "devicesdk://docs/index" }),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const contents = (
			res.body as McpEnvelope<{
				contents: { uri: string; mimeType: string; text: string }[];
			}>
		).result?.contents;
		expect(contents?.[0]?.mimeType).toBe("application/json");
		const map = JSON.parse(contents?.[0]?.text ?? "{}") as {
			pages: Record<string, { title: string; sections: { anchor: string }[] }>;
		};
		const page = map.pages["/guides/using-i2c/"];
		expect(page.title).toBe("Using I2C");
		expect(page.sections.some((s) => s.anchor === "scan-for-devices")).toBe(
			true,
		);
	});

	test("resources/read serves page markdown through the URI template", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			body: rpc("resources/read", {
				uri: "devicesdk://docs/guides/using-i2c/",
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		const contents = (
			res.body as McpEnvelope<{
				contents: { uri: string; mimeType: string; text: string }[];
			}>
		).result?.contents;
		expect(contents?.[0]?.mimeType).toBe("text/markdown");
		expect(contents?.[0]?.text).toContain("## Scan for devices");
	});
});

/**
 * F2.6 parity: onewire_* and dht_read must be accepted by both channels, and
 * both must gate them on the firmware's announced capabilities. The command
 * type lists are derived from DEVICE_COMMAND_TYPES (unit-tested in
 * tests/unit/command-types.test.ts); this suite proves the wire behaviour,
 * including the handshake gate, end to end.
 */
describe("POST /mcp: sensor command parity (F2.6)", () => {
	const PROJECT = "mcp-sensors";
	let owner: TestUser;
	let device: DeviceSim | undefined;
	let gatedDevice: DeviceSim | undefined;

	beforeAll(async () => {
		owner = await srv.register({
			email: `mcp-sensors-${crypto.randomUUID()}@example.com`,
		});
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: PROJECT, name: "Sensors" },
		});
		for (const slug of ["dev", "gated", "offline"]) {
			await srv.post(`/v1/projects/${PROJECT}/devices`, {
				token: owner.token,
				body: { device_id: slug, name: slug },
			});
		}
		await srv.put(`/v1/projects/${PROJECT}/devices/dev/script`, {
			token: owner.token,
			body: { script: deviceScriptSource(), entrypoint: "Entry" },
		});
		await srv.put(`/v1/projects/${PROJECT}/devices/gated/script`, {
			token: owner.token,
			body: { script: deviceScriptSource(), entrypoint: "Entry" },
		});
	});

	/** Polls device status until the handshake landed. */
	async function waitConnected(deviceSlug: string): Promise<void> {
		const deadline = Date.now() + 5000;
		while (Date.now() < deadline) {
			const status = await srv.get(
				`/v1/projects/${PROJECT}/devices/${deviceSlug}/status`,
				{ token: owner.token },
			);
			const result = status.body as {
				result?: { connected: boolean; protocol: number | null };
			};
			if (result.result?.connected && result.result.protocol === 1) return;
			await Bun.sleep(25);
		}
		throw new Error(`device ${deviceSlug} never completed the handshake`);
	}

	test("REST accepts onewire_search/onewire_read_temp/dht_read (validated, not 400)", async () => {
		// Valid payloads: the HTTP contract now rejects missing fields up front
		// (400 invalid_argument), so an empty payload would never reach dispatch.
		const payloads: Record<string, Record<string, unknown>> = {
			onewire_search: { pin: 4 },
			onewire_read_temp: { pin: 4 },
			dht_read: { pin: 4, model: "dht22" },
		};
		for (const type of Object.keys(payloads)) {
			const res = await srv.post(
				`/v1/projects/${PROJECT}/devices/offline/command`,
				{
					token: owner.token,
					body: { type, payload: payloads[type] },
				},
			);
			// The device is offline: the point is that the command type passed
			// validation and reached dispatch (503), not "invalid command type" (400).
			expect({ type, status: res.status }).toEqual({ type, status: 503 });
		}
	});

	test("both channels reject sensor commands the firmware did not announce", async () => {
		gatedDevice = await srv.connectDevice(owner.token, PROJECT, "gated");
		gatedDevice.sendConnected({ capabilities: ["reboot"] });
		await waitConnected("gated");

		const rest = await srv.post(
			`/v1/projects/${PROJECT}/devices/gated/command`,
			{
				token: owner.token,
				body: { type: "onewire_read_temp", payload: { pin: 4 } },
			},
		);
		expect(rest.status).toBe(400);
		expect((rest.body as { code?: string }).code).toBe("command_not_supported");

		const mcp = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_send_command", {
				projectId: PROJECT,
				deviceId: "gated",
				type: "dht_read",
				payload: { pin: 15, model: "dht22" },
			}),
			headers: MCP_HEADERS,
		});
		const error = parseToolError(mcp.body as McpEnvelope<ToolCallResult>);
		expect(error.code).toBe("command_not_supported");
		expect(error.hint).toContain("Reflash");
		expect(error.details?.status).toBe(400);

		// Close before the file-level teardown stops the server/DB.
		await gatedDevice?.close();
		gatedDevice = undefined;
	});

	test("an announced sensor command is forwarded and its result comes back structured", async () => {
		device = await srv.connectDevice(owner.token, PROJECT, "dev");
		const stopAck = device.startAutoAck("command_result", {
			temperature: 21.5,
		});
		device.sendConnected({
			capabilities: [
				"reboot",
				"onewire_search",
				"onewire_read_temp",
				"dht_read",
			],
		});
		await waitConnected("dev");

		const payloads: Record<string, Record<string, unknown>> = {
			onewire_search: { pin: 4 },
			onewire_read_temp: { pin: 4 },
			dht_read: { pin: 4, model: "dht22" },
		};
		for (const type of Object.keys(payloads)) {
			const res = await srv.post("/mcp", {
				token: owner.token,
				body: toolCall("devicesdk_send_command", {
					projectId: PROJECT,
					deviceId: "dev",
					type,
					payload: payloads[type],
				}),
				headers: MCP_HEADERS,
			});
			const result = (res.body as McpEnvelope<ToolCallResult>).result;
			expect({ type, isError: result?.isError }).toEqual({
				type,
				isError: false,
			});
			const structured = result?.structuredContent as {
				success: boolean;
				result: { type: string };
			};
			expect(structured.success).toBe(true);
			expect(structured.result.type).toBe("command_result");
		}
		stopAck();
		await device?.close();
		device = undefined;
	});
});
