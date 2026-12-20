import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { logger } from "../../src/foundation/logger";
import { MCP_MAX_REQUEST_BODY_BYTES } from "../../src/mcp/route";
import { TOOL_SCOPES } from "../../src/mcp/tools";
import { TestServer, type TestUser } from "../harness";

/**
 * Plans/024 (F5): modern MCP 2026-07-28 serving next to the legacy 2025
 * stateless fallback, plus the Host/Origin guard and MCP_LEGACY_CLIENTS=reject.
 */
const MODERN_VERSION = "2026-07-28";
const META = {
	"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
	"io.modelcontextprotocol/clientInfo": {
		name: "modern-test",
		version: "1.0.0",
	},
	"io.modelcontextprotocol/clientCapabilities": {},
};
const BASE_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};
const MODERN_HEADERS = {
	...BASE_HEADERS,
	"mcp-protocol-version": MODERN_VERSION,
};

interface RpcResponse {
	jsonrpc?: string;
	id?: number | null;
	result?: Record<string, unknown>;
	error?: { code: number; message: string; data?: Record<string, unknown> };
}

function modernHeaders(method: string, name?: string) {
	return {
		...MODERN_HEADERS,
		"mcp-method": method,
		...(name ? { "mcp-name": name } : {}),
	};
}

function modernBody(
	method: string,
	params: Record<string, unknown> = {},
	id = 1,
	meta: Record<string, unknown> = META,
) {
	return {
		jsonrpc: "2.0",
		id,
		method,
		params: { ...params, _meta: meta },
	};
}

function legacyBody(
	method: string,
	params: Record<string, unknown> = {},
	id = 1,
) {
	return { jsonrpc: "2.0", id, method, params };
}

let srv: TestServer;
let owner: TestUser;

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-modern-${crypto.randomUUID()}@example.com`,
	});
});

afterAll(async () => {
	await srv.stop();
});

describe("modern 2026-07-28 serving", () => {
	test("requires authentication like legacy", async () => {
		const res = await srv.post("/mcp", {
			headers: modernHeaders("server/discover"),
			body: modernBody("server/discover"),
		});
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate") ?? "").toContain(
			"resource_metadata",
		);
	});

	test("server/discover advertises 2026-07-28, capabilities, instructions and resultType", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("server/discover"),
			body: modernBody("server/discover"),
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type") ?? "").toContain("application/json");
		const body = res.body as RpcResponse;
		const result = body.result ?? {};
		expect(result.supportedVersions).toContain(MODERN_VERSION);
		expect(result.resultType).toBe("complete");
		expect(result.capabilities).toEqual({
			tools: { listChanged: true },
			resources: { listChanged: true },
			prompts: { listChanged: true },
		});
		expect(typeof result.ttlMs).toBe("number");
		expect(result.cacheScope).toBe("private");
		expect(
			(
				result._meta as
					| { "io.modelcontextprotocol/serverInfo"?: { name?: string } }
					| undefined
			)?.["io.modelcontextprotocol/serverInfo"]?.name,
		).toBe("devicesdk");
		const instructions = String(result.instructions ?? "");
		expect(instructions).toContain("slugs");
		expect(instructions).toContain("untrusted");
	});

	test("tools/list returns the same catalogue with outputSchema, annotations and resultType", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/list"),
			body: modernBody("tools/list"),
		});
		expect(res.status).toBe(200);
		const result = (res.body as RpcResponse).result ?? {};
		expect(result.resultType).toBe("complete");
		expect(typeof result.ttlMs).toBe("number");
		const tools = result.tools as {
			name: string;
			inputSchema?: Record<string, unknown>;
			outputSchema?: Record<string, unknown>;
			annotations?: Record<string, unknown>;
		}[];
		expect(tools.map((tool) => tool.name).sort()).toEqual(
			Object.keys(TOOL_SCOPES).sort(),
		);
		for (const tool of tools) {
			expect(tool.inputSchema?.type).toBe("object");
			expect(tool.outputSchema?.type).toBe("object");
			expect(tool.annotations).toBeDefined();
		}
	});

	test("tools/list requires the Mcp-Method standard header", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: MODERN_HEADERS,
			body: modernBody("tools/list"),
		});
		expect(res.status).toBe(400);
		const error = (res.body as RpcResponse).error;
		expect(error?.code).toBe(-32020);
		expect(error?.message).toContain("Mcp-Method");
	});

	test("tools/call with _meta and Mcp-Method/Mcp-Name headers returns structured resultType complete", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/call", "devicesdk_whoami"),
			body: modernBody("tools/call", {
				name: "devicesdk_whoami",
				arguments: {},
			}),
		});
		expect(res.status).toBe(200);
		const result = (res.body as RpcResponse).result as {
			resultType?: string;
			isError?: boolean;
			content?: { type: string; text: string }[];
			structuredContent?: { success?: boolean; result?: { email?: string } };
		};
		expect(result.resultType).toBe("complete");
		expect(result.isError).toBe(false);
		expect(result.structuredContent?.success).toBe(true);
		expect(result.structuredContent?.result?.email).toBe(owner.user.email);
		expect(JSON.parse(result.content?.[0]?.text ?? "{}")).toEqual(
			result.structuredContent,
		);
	});

	test("tools/call with arguments and scope enforcement works in modern mode", async () => {
		await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "modern-proj", name: "Modern" },
		});
		const list = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/call", "devicesdk_list_projects"),
			body: modernBody("tools/call", {
				name: "devicesdk_list_projects",
				arguments: {},
			}),
		});
		expect(list.status).toBe(200);
		const listResult = (list.body as RpcResponse).result as {
			resultType?: string;
			isError?: boolean;
			structuredContent?: {
				success?: boolean;
				result?: { items?: { project_slug: string }[] };
			};
		};
		expect(listResult.resultType).toBe("complete");
		expect(listResult.isError).toBe(false);
		expect(
			listResult.structuredContent?.result?.items?.some(
				(project) => project.project_slug === "modern-proj",
			),
		).toBe(true);

		const hardwareToken = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["hardware"], description: "modern hardware only" },
		});
		const token = (hardwareToken.body as { result: { token: string } }).result
			.token;
		const denied = await srv.post("/mcp", {
			token,
			headers: modernHeaders("tools/call", "devicesdk_create_project"),
			body: modernBody("tools/call", {
				name: "devicesdk_create_project",
				arguments: { projectSlug: "denied-modern" },
			}),
		});
		expect(denied.status).toBe(200);
		const deniedResult = (denied.body as RpcResponse).result as {
			resultType?: string;
			isError?: boolean;
			structuredContent?: { success?: boolean; error?: { code?: string } };
		};
		expect(deniedResult.resultType).toBe("complete");
		expect(deniedResult.isError).toBe(true);
		expect(deniedResult.structuredContent?.error?.code).toBe(
			"insufficient_scope",
		);
	});

	test("tools/call requires a matching Mcp-Name header", async () => {
		const missingName = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/call"),
			body: modernBody("tools/call", {
				name: "devicesdk_whoami",
				arguments: {},
			}),
		});
		expect(missingName.status).toBe(400);
		expect((missingName.body as RpcResponse).error?.code).toBe(-32020);
		expect((missingName.body as RpcResponse).error?.message).toContain(
			"Mcp-Name",
		);

		const wrongName = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/call", "devicesdk_list_projects"),
			body: modernBody("tools/call", {
				name: "devicesdk_whoami",
				arguments: {},
			}),
		});
		expect(wrongName.status).toBe(400);
		expect((wrongName.body as RpcResponse).error?.code).toBe(-32020);
		expect((wrongName.body as RpcResponse).error?.message).toContain(
			"Mcp-Name",
		);
	});

	test("unsupported protocol version returns -32022 with the supported versions", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...MODERN_HEADERS,
				"mcp-protocol-version": "2026-99-99",
				"mcp-method": "tools/list",
			},
			body: modernBody("tools/list", {}, 1, {
				...META,
				"io.modelcontextprotocol/protocolVersion": "2026-99-99",
			}),
		});
		expect(res.status).toBe(400);
		const error = (res.body as RpcResponse).error;
		expect(error?.code).toBe(-32022);
		expect(error?.data?.supported).toEqual([MODERN_VERSION]);
		expect(error?.data?.requested).toBe("2026-99-99");
	});

	test("header/body protocol version mismatch is rejected with -32020", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("tools/list"),
			body: modernBody("tools/list", {}, 1, {
				...META,
				"io.modelcontextprotocol/protocolVersion": "2026-08-01",
			}),
		});
		expect(res.status).toBe(400);
		expect((res.body as RpcResponse).error?.code).toBe(-32020);
	});

	test("legacy 2025 initialize and tools/list still work by default, GET/DELETE stay 405", async () => {
		const init = await srv.post("/mcp", {
			token: owner.token,
			headers: BASE_HEADERS,
			body: legacyBody("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "legacy", version: "1.0.0" },
			}),
		});
		expect(init.status).toBe(200);
		const initResult = (init.body as RpcResponse).result ?? {};
		expect((initResult.serverInfo as { name?: string } | undefined)?.name).toBe(
			"devicesdk",
		);
		expect(initResult.resultType).toBeUndefined();

		const list = await srv.post("/mcp", {
			token: owner.token,
			headers: BASE_HEADERS,
			body: legacyBody("tools/list"),
		});
		expect(list.status).toBe(200);
		expect((list.body as RpcResponse).result?.resultType).toBeUndefined();

		expect((await srv.get("/mcp")).status).toBe(405);
		expect((await srv.delete("/mcp")).status).toBe(405);
	});
});

describe("Host and Origin validation on /mcp", () => {
	test("Bearer auth with an unknown public Host is accepted and warns once per hostname", async () => {
		const host = `bearer-${crypto.randomUUID()}.example.test`;
		const warnSpy = spyOn(logger, "warn");
		try {
			const modern = await srv.post("/mcp", {
				token: owner.token,
				headers: { ...modernHeaders("server/discover"), host },
				body: modernBody("server/discover"),
			});
			expect(modern.status).toBe(200);

			// Same host on a legacy request: still accepted, no second warning.
			const legacy = await srv.post("/mcp", {
				token: owner.token,
				headers: { ...BASE_HEADERS, host },
				body: legacyBody("tools/list"),
			});
			expect(legacy.status).toBe(200);

			const hostWarnings = warnSpy.mock.calls.filter((call) =>
				JSON.stringify(call).includes(host),
			);
			expect(hostWarnings).toHaveLength(1);
			expect(hostWarnings[0]?.[0]).toContain(host);
			expect(hostWarnings[0]?.[1]).toEqual({ host });
			// Only the hostname is logged, never the credential.
			expect(JSON.stringify(hostWarnings[0])).not.toContain(owner.token);
		} finally {
			warnSpy.mockRestore();
		}
	});

	test("cookie/session auth accepts cookies but stays strict for an unknown Host", async () => {
		const cookie = `devicesdk-session=${owner.token}`;
		const allowed = await srv.post("/mcp", {
			headers: { ...modernHeaders("server/discover"), Cookie: cookie },
			body: modernBody("server/discover"),
		});
		expect(allowed.status).toBe(200);

		const host = `cookie-${crypto.randomUUID()}.example.test`;
		const denied = await srv.post("/mcp", {
			headers: { ...modernHeaders("server/discover"), host, Cookie: cookie },
			body: modernBody("server/discover"),
		});
		expect(denied.status).toBe(403);
		expect((denied.body as RpcResponse).error?.message).toContain(
			"Invalid Host",
		);

		const legacyDenied = await srv.post("/mcp", {
			headers: { ...BASE_HEADERS, host, Cookie: cookie },
			body: legacyBody("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "legacy", version: "1.0.0" },
			}),
		});
		expect(legacyDenied.status).toBe(403);
	});

	test("Origin must be allowlisted or match Host in both eras", async () => {
		const bad = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...modernHeaders("server/discover"),
				origin: "https://evil.example",
			},
			body: modernBody("server/discover"),
		});
		expect(bad.status).toBe(403);
		expect((bad.body as RpcResponse).error?.message).toContain(
			"Invalid Origin",
		);

		const legacyBad = await srv.post("/mcp", {
			token: owner.token,
			headers: { ...BASE_HEADERS, origin: "https://evil.example" },
			body: legacyBody("tools/list"),
		});
		expect(legacyBad.status).toBe(403);

		// An unknown Host admitted by Bearer still rejects a foreign Origin.
		const host = `origin-${crypto.randomUUID()}.example.test`;
		const foreignOrigin = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...modernHeaders("server/discover"),
				host,
				origin: "https://evil.example",
			},
			body: modernBody("server/discover"),
		});
		expect(foreignOrigin.status).toBe(403);

		// Same-origin with the request Host is accepted (Bearer bypasses the
		// Host allowlist, Origin matches Host).
		const sameOrigin = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...modernHeaders("server/discover"),
				host,
				origin: `https://${host}`,
			},
			body: modernBody("server/discover"),
		});
		expect(sameOrigin.status).toBe(200);

		const good = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...modernHeaders("server/discover"),
				origin: "http://localhost:3000",
			},
			body: modernBody("server/discover"),
		});
		expect(good.status).toBe(200);

		// Non-browser MCP clients send no Origin and pass.
		const noOrigin = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("server/discover"),
			body: modernBody("server/discover"),
		});
		expect(noOrigin.status).toBe(200);
	});

	test("MCP_ALLOWED_HOSTS admits a reverse-proxy hostname and its Origin", async () => {
		const proxied = await TestServer.start({
			MCP_ALLOWED_HOSTS: "proxy.example.test",
		});
		try {
			const user = await proxied.register({
				email: `mcp-proxy-${crypto.randomUUID()}@example.com`,
			});
			const ok = await proxied.post("/mcp", {
				token: user.token,
				headers: {
					...modernHeaders("server/discover"),
					host: "proxy.example.test",
					origin: "https://proxy.example.test",
				},
				body: modernBody("server/discover"),
			});
			expect(ok.status).toBe(200);
			const wrongOrigin = await proxied.post("/mcp", {
				token: user.token,
				headers: {
					...modernHeaders("server/discover"),
					host: "proxy.example.test",
					origin: "https://other.example.test",
				},
				body: modernBody("server/discover"),
			});
			expect(wrongOrigin.status).toBe(403);
		} finally {
			await proxied.stop();
		}
	});

	test("PUBLIC_URL admits its configured host for strict cookie auth", async () => {
		const publicHost = `public-${crypto.randomUUID()}.example.test`;
		const proxied = await TestServer.start({
			PUBLIC_URL: `https://${publicHost}:8443/base`,
		});
		try {
			const user = await proxied.register({
				email: `mcp-public-${crypto.randomUUID()}@example.com`,
			});
			const cookie = `devicesdk-session=${user.token}`;
			const ok = await proxied.post("/mcp", {
				headers: {
					...modernHeaders("server/discover"),
					host: publicHost,
					origin: `https://${publicHost}:8443`,
					Cookie: cookie,
				},
				body: modernBody("server/discover"),
			});
			expect(ok.status).toBe(200);

			const wrongOrigin = await proxied.post("/mcp", {
				headers: {
					...modernHeaders("server/discover"),
					host: publicHost,
					origin: "https://other.example.test",
					Cookie: cookie,
				},
				body: modernBody("server/discover"),
			});
			expect(wrongOrigin.status).toBe(403);
		} finally {
			await proxied.stop();
		}
	});

	test("literal IP Hosts are accepted even for strict cookie auth", async () => {
		const cookie = `devicesdk-session=${owner.token}`;
		for (const host of ["203.0.113.42", "[2001:db8::42]"]) {
			const res = await srv.post("/mcp", {
				headers: { ...modernHeaders("server/discover"), host, Cookie: cookie },
				body: modernBody("server/discover"),
			});
			expect({ host, status: res.status }).toEqual({ host, status: 200 });

			const badOrigin = await srv.post("/mcp", {
				headers: {
					...modernHeaders("server/discover"),
					host,
					origin: "https://evil.example",
					Cookie: cookie,
				},
				body: modernBody("server/discover"),
			});
			expect({ host, status: badOrigin.status }).toEqual({
				host,
				status: 403,
			});
		}
	});
});

describe("MCP request body cap", () => {
	test("rejects a Content-Length above the cap early with 413", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: {
				...modernHeaders("server/discover"),
				"content-length": String(MCP_MAX_REQUEST_BODY_BYTES + 1),
			},
			body: modernBody("server/discover"),
		});
		expect(res.status).toBe(413);
		const error = (res.body as RpcResponse).error;
		expect(error?.code).toBe(-32000);
		expect(error?.message).toContain("Payload Too Large");
	});

	test("cuts a body without Content-Length at the cap with 413", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: modernHeaders("server/discover"),
			rawBody: "x".repeat(MCP_MAX_REQUEST_BODY_BYTES + 1),
		});
		expect(res.status).toBe(413);
		const error = (res.body as RpcResponse).error;
		expect(error?.code).toBe(-32000);
		expect(error?.message).toContain("Payload Too Large");
	});
});

describe("MCP_LEGACY_CLIENTS=reject (modern-only)", () => {
	let strict: TestServer;
	let strictOwner: TestUser;

	beforeAll(async () => {
		strict = await TestServer.start({ MCP_LEGACY_CLIENTS: "reject" });
		strictOwner = await strict.register({
			email: `mcp-strict-${crypto.randomUUID()}@example.com`,
		});
	});

	afterAll(async () => {
		await strict.stop();
	});

	test("refuses legacy initialize with 400 and -32022", async () => {
		const res = await strict.post("/mcp", {
			token: strictOwner.token,
			headers: BASE_HEADERS,
			body: legacyBody("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "legacy", version: "1.0.0" },
			}),
		});
		expect(res.status).toBe(400);
		const error = (res.body as RpcResponse).error;
		expect(error?.code).toBe(-32022);
		expect(error?.data?.supported).toEqual([MODERN_VERSION]);
		expect(error?.data?.requested).toBe("2025-06-18");
	});

	test("refuses envelope-less legacy tools/list with -32022", async () => {
		const res = await strict.post("/mcp", {
			token: strictOwner.token,
			headers: BASE_HEADERS,
			body: legacyBody("tools/list"),
		});
		expect(res.status).toBe(400);
		expect((res.body as RpcResponse).error?.code).toBe(-32022);
	});

	test("still serves modern requests and answers GET/DELETE with 405", async () => {
		const discover = await strict.post("/mcp", {
			token: strictOwner.token,
			headers: modernHeaders("server/discover"),
			body: modernBody("server/discover"),
		});
		expect(discover.status).toBe(200);
		expect((discover.body as RpcResponse).result?.resultType).toBe("complete");

		const call = await strict.post("/mcp", {
			token: strictOwner.token,
			headers: modernHeaders("tools/call", "devicesdk_whoami"),
			body: modernBody("tools/call", {
				name: "devicesdk_whoami",
				arguments: {},
			}),
		});
		expect(call.status).toBe(200);
		expect((call.body as RpcResponse).result?.structuredContent).toMatchObject({
			success: true,
		});

		expect((await strict.get("/mcp")).status).toBe(405);
		expect((await strict.delete("/mcp")).status).toBe(405);
	});
});
