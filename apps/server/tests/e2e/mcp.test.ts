import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_SCOPES } from "../../src/mcp/tools";
import { TestServer, type TestUser } from "../harness";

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
	"devicesdk_whoami",
	"devicesdk_list_projects",
	"devicesdk_list_devices",
	"devicesdk_device_status",
	"devicesdk_device_logs",
	"devicesdk_device_metrics",
	"devicesdk_project_metrics",
	"devicesdk_env_list",
	"devicesdk_list_script_versions",
	"devicesdk_docs_search",
	"devicesdk_docs_read",
	"devicesdk_env_set",
	"devicesdk_env_delete",
	"devicesdk_send_command",
	"devicesdk_upload_script",
	"devicesdk_deploy_version",
].sort();

interface McpEnvelope<T> {
	jsonrpc: string;
	id: number;
	result?: T;
}
interface ToolsListResult {
	tools: { name: string }[];
}
interface ToolCallResult {
	content: { type: string; text: string }[];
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

describe("POST /mcp: tools/list", () => {
	let owner: TestUser;
	beforeAll(async () => {
		owner = await srv.register({
			email: `mcp-list-${crypto.randomUUID()}@example.com`,
		});
	});

	test("returns exactly the 16 devicesdk_* tools", async () => {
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
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			code: string;
			required: string[];
			hint: string;
		};
		expect(parsed.code).toBe("insufficient_scope");
		expect(parsed.required).toEqual(["hardware"]);
		expect(parsed.hint).toContain("hardware");
		expect(parsed.hint).toContain("Tokens");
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
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			code: string;
			required: string[];
		};
		expect(parsed.code).toBe("insufficient_scope");
		expect(parsed.required).toEqual(["read"]);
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

	test("devicesdk_env_set then devicesdk_env_list roundtrips a key", async () => {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "mcp-env", name: "MCP Env" },
		});

		const setRes = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_env_set", {
				projectId: "mcp-env",
				vars: { FOO: "bar" },
			}),
			headers: MCP_HEADERS,
		});
		expect(setRes.status).toBe(200);
		expect((setRes.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			false,
		);

		const listRes = await srv.post("/mcp", {
			token: owner.token,
			body: toolCall("devicesdk_env_list", { projectId: "mcp-env" }),
			headers: MCP_HEADERS,
		});
		const parsed = parseToolBody(
			listRes.body as McpEnvelope<ToolCallResult>,
		) as { success: boolean; result: { vars: { key: string }[] } };
		expect(parsed.success).toBe(true);
		expect(parsed.result.vars.some((v) => v.key === "FOO")).toBe(true);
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

	test("devicesdk_send_command against an unconnected device -> isError (503)", async () => {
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
				type: "reboot",
			}),
			headers: MCP_HEADERS,
		});
		expect(res.status).toBe(200);
		expect((res.body as McpEnvelope<ToolCallResult>).result?.isError).toBe(
			true,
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
		const parsed = parseToolBody(res.body as McpEnvelope<ToolCallResult>) as {
			code: string;
			hint: string;
			suggestions: { path: string }[];
		};
		expect(parsed.code).toBe("not_found");
		expect(parsed.hint.length).toBeGreaterThan(0);
		expect(
			parsed.suggestions.some((s) => s.path === "/guides/using-i2c/"),
		).toBe(true);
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
