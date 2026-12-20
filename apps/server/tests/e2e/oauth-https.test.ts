import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer, type TestUser } from "../harness";

// The in-process Bun server answers any absolute URL, so a non-loopback host
// lets these tests model a real LAN client without touching the network.
const LAN_HOST = "devicesdk.lan";

function lan(path: string): string {
	return `http://${LAN_HOST}${path}`;
}

const HTTPS_HEADERS = { "x-forwarded-proto": "https" };

let srv: TestServer;
let srvNoProxy: TestServer;

beforeAll(async () => {
	// MCP Host validation only admits known hosts; opt this synthetic LAN name
	// in explicitly (the same MCP_ALLOWED_HOSTS an operator sets for custom DNS).
	srv = await TestServer.start({ MCP_ALLOWED_HOSTS: LAN_HOST });
	// Same app, but X-Forwarded-Proto must be ignored.
	srvNoProxy = await TestServer.start({ TRUST_PROXY: "false" });
});

afterAll(async () => {
	await srv.stop();
	await srvNoProxy.stop();
});

async function expectHttpsRequired(res: {
	status: number;
	body: unknown;
}): Promise<void> {
	expect(res.status).toBe(403);
	const body = res.body as { code: string; hint: string; docs: string };
	expect(body.code).toBe("oauth_requires_https");
	expect(body.hint).toContain("Authorization: Bearer");
	expect(body.hint).toContain("HTTPS");
	expect(body.docs).toContain("self-hosting");
}

describe("oauth over plain HTTP on the LAN", () => {
	test("every discovery and protocol endpoint returns oauth_requires_https", async () => {
		await expectHttpsRequired(
			await srv.get(lan("/.well-known/oauth-authorization-server")),
		);
		await expectHttpsRequired(
			await srv.get(lan("/.well-known/oauth-protected-resource")),
		);
		await expectHttpsRequired(
			await srv.get(lan("/.well-known/oauth-protected-resource/mcp")),
		);
		await expectHttpsRequired(
			await srv.post(lan("/oauth/register"), {
				body: {
					client_name: "lan client",
					redirect_uris: ["http://localhost:9999/cb"],
				},
			}),
		);
		await expectHttpsRequired(
			await srv.get(lan("/oauth/authorize"), {
				query: {
					response_type: "code",
					client_id: "whatever",
					redirect_uri: "http://localhost:9999/cb",
					code_challenge: "x".repeat(43),
					code_challenge_method: "S256",
				},
			}),
		);
		await expectHttpsRequired(
			await srv.post(lan("/oauth/token"), { body: {} }),
		);
	});

	test("a dashboard session does not unlock authorize on HTTP LAN", async () => {
		const user = await srv.register();
		const res = await srv.get(lan("/oauth/authorize"), {
			token: user.token,
			query: {
				response_type: "code",
				client_id: "whatever",
				redirect_uri: "http://localhost:9999/cb",
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
			},
		});
		await expectHttpsRequired(res);
	});

	test("POST /mcp 401 advertises only Bearer on HTTP (no discovery pointer)", async () => {
		const res = await srv.post(lan("/mcp"), {
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(res.status).toBe(401);
		const www = res.headers.get("www-authenticate") ?? "";
		expect(www.trim()).toBe("Bearer");
		expect(www).not.toContain("resource_metadata");
	});

	test("a Host: localhost request from a non-loopback peer is still refused", async () => {
		// The Host header is spoofable; the decision must use the socket peer.
		srv.setRemoteIp("192.168.1.50");
		try {
			await expectHttpsRequired(
				await srv.get("/.well-known/oauth-authorization-server"),
			);
			expect(
				(await srv.get("/.well-known/oauth-authorization-server")).status,
			).toBe(403);
		} finally {
			srv.setRemoteIp(null);
		}
	});

	test("a local proxy serving external traffic (loopback peer, XFP: http) is refused", async () => {
		srv.setRemoteIp("127.0.0.1");
		try {
			const res = await srv.get(
				lan("/.well-known/oauth-authorization-server"),
				{ headers: { "x-forwarded-proto": "http" } },
			);
			await expectHttpsRequired(res);
		} finally {
			srv.setRemoteIp(null);
		}
	});

	test("X-Forwarded-For non-loopback defeats the loopback shortcut", async () => {
		srv.setRemoteIp("127.0.0.1");
		try {
			const external = await srv.get(
				"/.well-known/oauth-authorization-server",
				{ headers: { "x-forwarded-for": "203.0.113.9" } },
			);
			await expectHttpsRequired(external);

			const local = await srv.get("/.well-known/oauth-authorization-server", {
				headers: { "x-forwarded-for": "127.0.0.1" },
			});
			expect(local.status).toBe(200);
		} finally {
			srv.setRemoteIp(null);
		}
	});

	test("static scoped API tokens work over HTTP LAN (REST and MCP)", async () => {
		const user = await srv.register();
		const created = await srv.post("/v1/tokens", {
			token: user.token,
			body: { scopes: ["read", "write"], description: "lan token" },
		});
		const token = (created.body as { result: { token: string } }).result.token;

		const projects = await srv.get(lan("/v1/projects"), { token });
		expect(projects.status).toBe(200);

		const mcp = await srv.post(lan("/mcp"), {
			token,
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(mcp.status).toBe(200);
	});
});

describe("oauth with HTTPS (trusted proxy) and loopback", () => {
	test("X-Forwarded-Proto https enables discovery and the consent page", async () => {
		const discovery = await srv.get(
			lan("/.well-known/oauth-authorization-server"),
			{ headers: HTTPS_HEADERS },
		);
		expect(discovery.status).toBe(200);
		expect((discovery.body as { issuer: string }).issuer).toBe(
			`http://${LAN_HOST}`,
		);

		const resource = await srv.get(
			lan("/.well-known/oauth-protected-resource"),
			{ headers: HTTPS_HEADERS },
		);
		expect(resource.status).toBe(200);

		const client = await srv.post(lan("/oauth/register"), {
			headers: HTTPS_HEADERS,
			body: {
				client_name: "https client",
				redirect_uris: ["http://localhost:9999/cb"],
			},
		});
		expect(client.status).toBe(201);
		const clientId = (client.body as { client_id: string }).client_id;

		const user = await srv.register();
		const consent = await srv.get(lan("/oauth/authorize"), {
			token: user.token,
			headers: HTTPS_HEADERS,
			query: {
				response_type: "code",
				client_id: clientId,
				redirect_uri: "http://localhost:9999/cb",
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
				scope: "read write",
			},
		});
		expect(consent.status).toBe(200);
		expect(consent.text).toContain("Permissions requested by this client");
	});

	test("X-Forwarded-Proto https announces discovery in the /mcp 401", async () => {
		const res = await srv.post(lan("/mcp"), {
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...HTTPS_HEADERS,
			},
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
		});
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate") ?? "").toContain(
			"resource_metadata",
		);
	});

	test("the forwarded header is ignored when TRUST_PROXY is off", async () => {
		const discovery = await srvNoProxy.get(
			lan("/.well-known/oauth-authorization-server"),
			{ headers: HTTPS_HEADERS },
		);
		await expectHttpsRequired(discovery);

		const mcp = await srvNoProxy.post(lan("/mcp"), {
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...HTTPS_HEADERS,
			},
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
		});
		expect(mcp.headers.get("www-authenticate")?.trim()).toBe("Bearer");

		// Forwarded headers are ignored entirely: a loopback request with a
		// forged `http` proto still counts as loopback-secure.
		const loopback = await srvNoProxy.get(
			"/.well-known/oauth-authorization-server",
			{ headers: { "x-forwarded-proto": "http" } },
		);
		expect(loopback.status).toBe(200);
	});

	test("loopback (localhost) still allows OAuth without HTTPS", async () => {
		const discovery = await srv.get("/.well-known/oauth-authorization-server");
		expect(discovery.status).toBe(200);

		const mcp = await srv.post("/mcp", {
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(mcp.status).toBe(401);
		expect(mcp.headers.get("www-authenticate") ?? "").toContain(
			"resource_metadata",
		);
	});

	test("a real https request scheme is trusted without TRUST_PROXY", async () => {
		const httpsSrv = await TestServer.start({ TRUST_PROXY: "false" });
		try {
			const url = httpsSrv.baseUrl.replace("http://", "https://");
			const res = await httpsSrv.get(
				`${url}/.well-known/oauth-authorization-server`,
			);
			expect(res.status).toBe(200);
		} finally {
			await httpsSrv.stop();
		}
	});
});

describe("oauth https: legacy behaviour stays intact", () => {
	test("session cookie login for CLI approval still works on loopback", async () => {
		const user: TestUser = await srv.register();
		const res = await srv.get("/cli/auth", { token: user.token });
		expect(res.status).toBe(200);
	});
});
