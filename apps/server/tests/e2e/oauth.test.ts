import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer, type TestUser } from "../harness";

function form(fields: Record<string, string>): string {
	return new URLSearchParams(fields).toString();
}

function oauthCsrfCookie(headers: Headers): string {
	const raw = headers.get("set-cookie") ?? "";
	const m = raw.match(/oauth_csrf=([^;]+)/);
	if (!m) throw new Error(`no oauth_csrf cookie in: ${raw}`);
	return decodeURIComponent(m[1]);
}

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function generatePkcePair(): Promise<{
	verifier: string;
	challenge: string;
}> {
	const verifierBytes = new Uint8Array(32);
	crypto.getRandomValues(verifierBytes);
	const verifier = base64UrlEncode(verifierBytes);
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const challenge = base64UrlEncode(new Uint8Array(digest));
	return { verifier, challenge };
}

interface RegisteredClient {
	client_id: string;
	client_name: string;
	redirect_uris: string[];
}

async function registerClient(
	srv: TestServer,
	redirectUri = "http://localhost:9999/cb",
	clientName = "test client",
): Promise<RegisteredClient> {
	const res = await srv.post("/oauth/register", {
		body: { client_name: clientName, redirect_uris: [redirectUri] },
	});
	if (res.status !== 201) {
		throw new Error(`register client failed: ${res.status} ${res.text}`);
	}
	return res.body as RegisteredClient;
}

/**
 * Drives GET /oauth/authorize (consent page + CSRF cookie) then POST
 * /oauth/authorize (approve/deny). Returns the final response so callers can
 * inspect status/Location without this helper hiding failures.
 */
async function driveAuthorize(
	srv: TestServer,
	token: string,
	params: {
		clientId: string;
		redirectUri: string;
		codeChallenge: string;
		state?: string;
		/** Requested scopes (space-delimited, as on the wire). */
		scope?: string;
		/** Scopes the user ticks on the consent form. Defaults to read+write. */
		grantedScopes?: string[];
	},
	action: "approve" | "deny" = "approve",
): Promise<{ status: number; location: string | null; bodyText: string }> {
	const query: Record<string, string> = {
		response_type: "code",
		client_id: params.clientId,
		redirect_uri: params.redirectUri,
		code_challenge: params.codeChallenge,
		code_challenge_method: "S256",
	};
	if (params.state !== undefined) query.state = params.state;
	if (params.scope !== undefined) query.scope = params.scope;

	const page = await srv.get("/oauth/authorize", { token, query });
	if (page.status !== 200) {
		return {
			status: page.status,
			location: page.headers.get("location"),
			bodyText: page.text,
		};
	}
	const csrf = oauthCsrfCookie(page.headers);

	const body = new URLSearchParams({
		...query,
		requested_scope: params.scope ?? "read write",
		csrf_token: csrf,
		action,
	});
	// The server rebuilds the consent form from `requested_scope`, not from the
	// original query string.
	body.delete("scope");
	if (action === "approve") {
		for (const scope of params.grantedScopes ?? ["read", "write"]) {
			body.append("scope", scope);
		}
	}

	const post = await srv.post("/oauth/authorize", {
		token,
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Cookie: `oauth_csrf=${csrf}`,
		},
		rawBody: body.toString(),
	});
	return {
		status: post.status,
		location: post.headers.get("location"),
		bodyText: post.text,
	};
}

function codeFromLocation(location: string | null): string {
	if (!location) throw new Error("no Location header");
	const url = new URL(location);
	const code = url.searchParams.get("code");
	if (!code) throw new Error(`no code in Location: ${location}`);
	return code;
}

interface TokenResponse {
	access_token: string;
	token_type: string;
	expires_in: number;
	scope?: string;
}

async function exchangeCode(
	srv: TestServer,
	params: {
		code: string;
		redirectUri: string;
		clientId: string;
		codeVerifier: string;
	},
) {
	return srv.post("/oauth/token", {
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		rawBody: form({
			grant_type: "authorization_code",
			code: params.code,
			redirect_uri: params.redirectUri,
			client_id: params.clientId,
			code_verifier: params.codeVerifier,
		}),
	});
}

describe("oauth: discovery metadata", () => {
	let srv: TestServer;
	beforeAll(async () => {
		srv = await TestServer.start();
	});
	afterAll(() => srv.stop());

	test("authorization-server metadata: issuer matches the request origin", async () => {
		const res = await srv.get("/.well-known/oauth-authorization-server");
		expect(res.status).toBe(200);
		const body = res.body as Record<string, unknown>;
		expect(body.issuer).toBe(srv.baseUrl);
		expect(body.authorization_endpoint).toBe(`${srv.baseUrl}/oauth/authorize`);
		expect(body.token_endpoint).toBe(`${srv.baseUrl}/oauth/token`);
		expect(body.registration_endpoint).toBe(`${srv.baseUrl}/oauth/register`);
		expect(body.code_challenge_methods_supported).toEqual(["S256"]);
		expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
	});

	test("protected-resource metadata points at /mcp on this origin", async () => {
		const res = await srv.get("/.well-known/oauth-protected-resource");
		expect(res.status).toBe(200);
		const body = res.body as Record<string, unknown>;
		expect(body.resource).toBe(`${srv.baseUrl}/mcp`);
		expect(body.authorization_servers).toEqual([srv.baseUrl]);
	});

	test("protected-resource metadata is also served at the /mcp-suffixed path", async () => {
		const res = await srv.get("/.well-known/oauth-protected-resource/mcp");
		expect(res.status).toBe(200);
		expect((res.body as Record<string, unknown>).resource).toBe(
			`${srv.baseUrl}/mcp`,
		);
	});
});

describe("oauth: dynamic client registration", () => {
	let srv: TestServer;
	beforeAll(async () => {
		srv = await TestServer.start();
	});
	afterAll(() => srv.stop());

	test("happy path: 201 with a client_id and echoed metadata", async () => {
		const res = await srv.post("/oauth/register", {
			body: {
				client_name: "curl test",
				redirect_uris: ["http://localhost:9999/cb"],
			},
		});
		expect(res.status).toBe(201);
		const body = res.body as RegisteredClient & {
			token_endpoint_auth_method: string;
		};
		expect(typeof body.client_id).toBe("string");
		expect(body.client_name).toBe("curl test");
		expect(body.redirect_uris).toEqual(["http://localhost:9999/cb"]);
		expect(body.token_endpoint_auth_method).toBe("none");
	});

	test("bad redirect_uri -> 400 invalid_client_metadata", async () => {
		const res = await srv.post("/oauth/register", {
			body: { client_name: "bad", redirect_uris: ["notaurl"] },
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe(
			"invalid_client_metadata",
		);
	});

	test("missing redirect_uris -> 400 invalid_client_metadata", async () => {
		const res = await srv.post("/oauth/register", {
			body: { client_name: "no redirects" },
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe(
			"invalid_client_metadata",
		);
	});

	test("default client_name is applied when omitted", async () => {
		const res = await srv.post("/oauth/register", {
			body: { redirect_uris: ["https://example.com/cb"] },
		});
		expect(res.status).toBe(201);
		expect((res.body as RegisteredClient).client_name).toBe("MCP client");
	});

	test("scriptable/embedding schemes -> 400 invalid_client_metadata", async () => {
		for (const uri of [
			"javascript:alert(1)",
			"data:text/html,hi",
			"vbscript:msgbox(1)",
			"file:///etc/passwd",
			"about:blank",
			"ws://example.com/cb",
			"wss://example.com/cb",
			"ftp://example.com/cb",
			"blob:https://example.com/1234",
			"filesystem:https://example.com/temporary/x",
			"view-source:https://example.com/",
			"intent://scan/#Intent;scheme=zxing;end",
		]) {
			const res = await srv.post("/oauth/register", {
				body: { client_name: "xss", redirect_uris: [uri] },
			});
			expect(res.status).toBe(400);
			expect((res.body as { error: string }).error).toBe(
				"invalid_client_metadata",
			);
		}
	});

	test("http on a public host or with userinfo -> 400 invalid_client_metadata", async () => {
		for (const uri of [
			"http://example.com/cb",
			"http://8.8.8.8/cb",
			// above the RFC1918 172.16/12 upper bound = public
			"http://172.32.0.1/cb",
			// DNS names that merely start with a private prefix are public
			"http://10.evil.com/cb",
			"http://192.168.evil.com/cb",
			// userinfo in an http URI is rejected regardless of host
			"http://example.com@localhost/cb",
		]) {
			const res = await srv.post("/oauth/register", {
				body: { client_name: "public http", redirect_uris: [uri] },
			});
			expect(res.status).toBe(400);
			expect((res.body as { error: string }).error).toBe(
				"invalid_client_metadata",
			);
		}
	});

	test("https, loopback/LAN http, mDNS names, and native-app schemes are accepted", async () => {
		for (const uri of [
			"https://example.com/cb",
			"https://example.com:8443/cb",
			"http://localhost:9999/cb",
			"http://127.0.0.1:8080/cb",
			"http://[::1]:3000/cb",
			"http://10.0.0.5:8080/cb",
			"http://192.168.1.50:8080/cb",
			"http://172.16.0.8:8080/cb",
			"http://172.31.255.1:8080/cb",
			"http://169.254.10.1:8080/cb",
			"http://[fd00::1]:8080/cb",
			"http://[fe80::1]:8080/cb",
			"http://mybox.local:8080/cb",
			"cursor://oauth/callback",
			"vscode://oauth/callback",
		]) {
			const res = await srv.post("/oauth/register", {
				body: { client_name: "ok client", redirect_uris: [uri] },
			});
			expect(res.status).toBe(201);
		}
	});

	test("redirect_uris list and each URI are bounded", async () => {
		const tooMany = Array.from(
			{ length: 11 },
			(_, i) => `https://example.com/cb${i}`,
		);
		const many = await srv.post("/oauth/register", {
			body: { client_name: "many", redirect_uris: tooMany },
		});
		expect(many.status).toBe(400);

		const tooLong = await srv.post("/oauth/register", {
			body: {
				client_name: "long",
				redirect_uris: [`https://example.com/${"a".repeat(2048)}`],
			},
		});
		expect(tooLong.status).toBe(400);
	});
});

describe("oauth: full authorization code + PKCE flow", () => {
	let srv: TestServer;
	let user: TestUser;
	let client: RegisteredClient;
	const redirectUri = "http://localhost:9999/cb";

	beforeAll(async () => {
		srv = await TestServer.start();
		user = await srv.register({
			email: `oauth-flow-${crypto.randomUUID()}@example.com`,
		});
		client = await registerClient(srv, redirectUri, "flow client");
	});
	afterAll(() => srv.stop());

	test("approve -> redirect with code + state -> token exchange -> access token works on /mcp", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
			state: "xyz123",
		});
		expect(auth.status).toBe(302);
		const location = new URL(auth.location ?? "");
		expect(location.origin + location.pathname).toBe(redirectUri);
		expect(location.searchParams.get("state")).toBe("xyz123");
		const code = codeFromLocation(auth.location);

		const tokenRes = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(tokenRes.status).toBe(200);
		const tokenBody = tokenRes.body as TokenResponse;
		expect(tokenBody.token_type).toBe("Bearer");
		expect(tokenBody.expires_in).toBe(2592000);
		expect(typeof tokenBody.access_token).toBe("string");

		// The successful exchange stamps last_used_at so the janitor does not
		// sweep an actively used client as stale.
		const clientRow = srv.db
			.query("SELECT last_used_at FROM oauth_clients WHERE id = ?")
			.get(client.client_id) as { last_used_at: number | null } | null;
		expect(clientRow?.last_used_at).toBeGreaterThan(0);

		const mcpRes = await srv.post("/mcp", {
			token: tokenBody.access_token,
			body: {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "devicesdk_whoami", arguments: {} },
			},
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(mcpRes.status).toBe(200);
	});

	test("code is single-use: reusing it -> invalid_grant", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const first = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(first.status).toBe(200);

		const second = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(second.status).toBe(400);
		expect((second.body as { error: string }).error).toBe("invalid_grant");
	});

	test("expired code -> invalid_grant", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		// Force-expire the just-issued code directly in the test DB (the
		// harness exposes the raw bun:sqlite handle for exactly this).
		const row = srv.db
			.query(
				"SELECT id FROM oauth_auth_codes WHERE client_id = ?1 ORDER BY created_at DESC LIMIT 1",
			)
			.get(client.client_id) as { id: string };
		srv.db.run("UPDATE oauth_auth_codes SET expires_at = ?1 WHERE id = ?2", [
			Date.now() - 1000,
			row.id,
		]);

		const res = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe("invalid_grant");
	});

	test("code_verifier shorter than 43 characters -> invalid_request", async () => {
		const { challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const res = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: "too-short",
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe("invalid_request");
		expect(
			(res.body as { error_description: string }).error_description,
		).toContain("between 43 and 128");
	});

	test("code_verifier longer than 128 characters -> invalid_request", async () => {
		const { challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const res = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: "a".repeat(129),
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe("invalid_request");
	});

	test("wrong code_verifier -> invalid_grant", async () => {
		const { challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const res = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			// 43+ chars so it passes the RFC length check and fails the hash.
			codeVerifier: "totally-the-wrong-verifier-value-1234567890abcd",
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe("invalid_grant");
	});

	test("a failed validation does not consume the code, so the correct request can retry", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const wrong = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: "totally-the-wrong-verifier-value-12345-padding",
		});
		expect(wrong.status).toBe(400);

		// The code is still usable: only a request that passes validation
		// consumes it.
		const retry = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(retry.status).toBe(200);
	});

	test("two concurrent exchanges of the same code mint exactly one token", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const results = await Promise.all([
			exchangeCode(srv, {
				code,
				redirectUri,
				clientId: client.client_id,
				codeVerifier: verifier,
			}),
			exchangeCode(srv, {
				code,
				redirectUri,
				clientId: client.client_id,
				codeVerifier: verifier,
			}),
		]);
		const statuses = results.map((r) => r.status).sort();
		expect(statuses).toEqual([200, 400]);
		const loser = results.find((r) => r.status === 400);
		expect((loser?.body as { error: string }).error).toBe("invalid_grant");
	});

	test("the consent page shows the client id, the redirect destination, and a relative form action", async () => {
		const { challenge } = await generatePkcePair();
		const res = await srv.get("/oauth/authorize", {
			token: user.token,
			query: {
				response_type: "code",
				client_id: client.client_id,
				redirect_uri: redirectUri,
				code_challenge: challenge,
				code_challenge_method: "S256",
			},
		});
		expect(res.status).toBe(200);
		expect(res.text).toContain(client.client_id);
		expect(res.text).toContain("Redirect destination");
		expect(res.text).toContain("localhost:9999");
		expect(res.text).toContain(redirectUri);
		expect(res.text).toContain('action="/oauth/authorize"');
	});

	test("mismatched redirect_uri at token exchange -> invalid_grant", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);

		const res = await exchangeCode(srv, {
			code,
			redirectUri: "http://localhost:9999/DIFFERENT",
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(res.status).toBe(400);
		expect((res.body as { error: string }).error).toBe("invalid_grant");
	});

	test("deny -> redirect with error=access_denied, no code minted", async () => {
		const { challenge } = await generatePkcePair();
		const auth = await driveAuthorize(
			srv,
			user.token,
			{
				clientId: client.client_id,
				redirectUri,
				codeChallenge: challenge,
				state: "denystate",
			},
			"deny",
		);
		expect(auth.status).toBe(302);
		const location = new URL(auth.location ?? "");
		expect(location.searchParams.get("error")).toBe("access_denied");
		expect(location.searchParams.get("state")).toBe("denystate");
		expect(location.searchParams.has("code")).toBe(false);
	});

	test("unknown client_id or unregistered redirect_uri renders an error page, not a redirect", async () => {
		const res = await srv.get("/oauth/authorize", {
			token: user.token,
			query: {
				response_type: "code",
				client_id: "00000000-0000-0000-0000-000000000000",
				redirect_uri: redirectUri,
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
			},
		});
		expect(res.status).toBe(400);
		expect(res.headers.get("location")).toBeNull();
	});

	test("a stored redirect URI that is no longer allowed is refused at authorize time", async () => {
		// Simulate a client row created before the allowlist existed: the
		// registration endpoint would reject this URI today, and authorize
		// must not deliver a code to it either.
		const legacyId = crypto.randomUUID();
		const legacyRedirect = "http://example.com/cb";
		srv.db.run(
			"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at) VALUES (?1, ?2, ?3, ?4)",
			[legacyId, "legacy client", JSON.stringify([legacyRedirect]), Date.now()],
		);

		const res = await srv.get("/oauth/authorize", {
			token: user.token,
			query: {
				response_type: "code",
				client_id: legacyId,
				redirect_uri: legacyRedirect,
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
			},
		});
		expect(res.status).toBe(400);
		expect(res.headers.get("location")).toBeNull();
	});

	test("GET /oauth/authorize unauthenticated redirects to login", async () => {
		const res = await srv.get("/oauth/authorize", {
			query: {
				response_type: "code",
				client_id: client.client_id,
				redirect_uri: redirectUri,
				code_challenge: "x".repeat(43),
				code_challenge_method: "S256",
			},
		});
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toContain("/login");
	});
});

describe("oauth: minted token lifecycle", () => {
	let srv: TestServer;
	let user: TestUser;
	let client: RegisteredClient;
	const redirectUri = "http://localhost:9999/cb";

	beforeAll(async () => {
		srv = await TestServer.start();
		user = await srv.register({
			email: `oauth-lifecycle-${crypto.randomUUID()}@example.com`,
		});
		client = await registerClient(srv, redirectUri, "lifecycle client");
	});
	afterAll(() => srv.stop());

	test("minted token is listed in /v1/tokens as managed with an MCP description, and revocation locks out /mcp", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);
		const tokenRes = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		const accessToken = (tokenRes.body as TokenResponse).access_token;

		const list = await srv.get("/v1/tokens", { token: user.token });
		const items = (
			list.body as {
				result: {
					items: { id: string; managed?: boolean; description?: string }[];
				};
			}
		).result.items;
		const mine = items.find((t) => t.description === "MCP: lifecycle client");
		expect(mine).toBeDefined();
		expect(mine?.managed).toBe(true);

		// The token authenticates /mcp before revocation.
		const before = await srv.post("/mcp", {
			token: accessToken,
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(before.status).toBe(200);

		const del = await srv.delete(`/v1/tokens/${mine?.id}`, {
			token: user.token,
		});
		expect(del.status).toBe(200);

		const after = await srv.post("/mcp", {
			token: accessToken,
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(after.status).toBe(401);
	});
});

describe("oauth: token expiry regression (authenticateUser WHERE change)", () => {
	let srv: TestServer;
	let user: TestUser;
	let client: RegisteredClient;
	const redirectUri = "http://localhost:9999/cb";

	beforeAll(async () => {
		srv = await TestServer.start();
		user = await srv.register({
			email: `oauth-expiry-${crypto.randomUUID()}@example.com`,
		});
		client = await registerClient(srv, redirectUri, "expiry client");
	});
	afterAll(() => srv.stop());

	test("an OAuth-minted token stops working once its expires_at is in the past", async () => {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
		});
		const code = codeFromLocation(auth.location);
		const tokenRes = await exchangeCode(srv, {
			code,
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		const accessToken = (tokenRes.body as TokenResponse).access_token;

		// Sanity: works before we force-expire it.
		const before = await srv.get("/v1/projects", { token: accessToken });
		expect(before.status).toBe(200);

		srv.db.run(
			"UPDATE tokens SET expires_at = ?1 WHERE token_hash IN (SELECT token_hash FROM tokens WHERE user_id = ?2 ORDER BY created_at DESC LIMIT 1)",
			[Date.now() - 1000, user.user.id],
		);

		const afterRest = await srv.get("/v1/projects", { token: accessToken });
		expect(afterRest.status).toBe(401);

		const afterMcp = await srv.post("/mcp", {
			token: accessToken,
			body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
		});
		expect(afterMcp.status).toBe(401);
	});

	test("a NULL-expiry token (created via POST /v1/tokens) keeps working - no regression for existing tokens", async () => {
		const created = await srv.post("/v1/tokens", {
			token: user.token,
			body: { description: "never expires" },
		});
		const rawToken = (created.body as { result: { token: string } }).result
			.token;

		const res = await srv.get("/v1/projects", { token: rawToken });
		expect(res.status).toBe(200);
	});
});

describe("oauth: token scopes", () => {
	let srv: TestServer;
	let user: TestUser;
	let client: RegisteredClient;
	const redirectUri = "http://localhost:9999/cb";

	beforeAll(async () => {
		srv = await TestServer.start();
		user = await srv.register({
			email: `oauth-scopes-${crypto.randomUUID()}@example.com`,
		});
		client = await registerClient(srv, redirectUri, "scope client");
	});
	afterAll(() => srv.stop());

	async function mintToken(opts: {
		scope?: string;
		grantedScopes?: string[];
	}): Promise<{ response: TokenResponse; verifier: string }> {
		const { verifier, challenge } = await generatePkcePair();
		const auth = await driveAuthorize(
			srv,
			user.token,
			{
				clientId: client.client_id,
				redirectUri,
				codeChallenge: challenge,
				scope: opts.scope,
				grantedScopes: opts.grantedScopes,
			},
			"approve",
		);
		expect(auth.status).toBe(302);
		const tokenRes = await exchangeCode(srv, {
			code: codeFromLocation(auth.location),
			redirectUri,
			clientId: client.client_id,
			codeVerifier: verifier,
		});
		expect(tokenRes.status).toBe(200);
		return { response: tokenRes.body as TokenResponse, verifier };
	}

	test("no scope requested -> read+write token; write works, admin-only actions do not", async () => {
		const { response } = await mintToken({});
		expect(response.scope).toBe("read write");

		const read = await srv.get("/v1/projects", {
			token: response.access_token,
		});
		expect(read.status).toBe(200);

		const create = await srv.post("/v1/projects", {
			token: response.access_token,
			body: { project_slug: "oauth-write", name: "OAuth" },
		});
		expect(create.status).toBe(201);

		const del = await srv.delete("/v1/projects/oauth-write", {
			token: response.access_token,
		});
		expect(del.status).toBe(403);
		expect((del.body as { required: string[] }).required).toEqual(["admin"]);
	});

	test("hardware requested but not granted: token has only read+write", async () => {
		const { response } = await mintToken({
			scope: "read write hardware",
			grantedScopes: ["read", "write"],
		});
		expect(response.scope).toBe("read write");

		const cmd = await srv.post("/v1/projects/missing/devices/missing/command", {
			token: response.access_token,
			body: { type: "reboot", payload: {} },
		});
		expect(cmd.status).toBe(403);
		expect((cmd.body as { required: string[] }).required).toEqual(["hardware"]);
	});

	test("granting hardware mints a token that can reach the command route", async () => {
		const { response } = await mintToken({
			scope: "read hardware",
			grantedScopes: ["read", "hardware"],
		});
		expect(response.scope).toBe("read hardware");

		const cmd = await srv.post("/v1/projects/missing/devices/missing/command", {
			token: response.access_token,
			body: { type: "reboot", payload: {} },
		});
		expect(cmd.status).not.toBe(403);
		expect((cmd.body as { code?: string }).code).not.toBe("insufficient_scope");
	});

	test("admin is never grantable through OAuth -> invalid_scope redirect", async () => {
		const { challenge } = await generatePkcePair();
		const auth = await driveAuthorize(srv, user.token, {
			clientId: client.client_id,
			redirectUri,
			codeChallenge: challenge,
			scope: "read admin",
		});
		expect(auth.status).toBe(302);
		const location = new URL(auth.location ?? "");
		expect(location.searchParams.get("error")).toBe("invalid_scope");
		expect(location.searchParams.get("code")).toBeNull();
	});

	test("consent page lists requested scopes: read/write pre-checked, hardware not", async () => {
		const { challenge } = await generatePkcePair();
		const res = await srv.get("/oauth/authorize", {
			token: user.token,
			query: {
				response_type: "code",
				client_id: client.client_id,
				redirect_uri: redirectUri,
				code_challenge: challenge,
				code_challenge_method: "S256",
				scope: "read write hardware",
			},
		});
		expect(res.status).toBe(200);
		expect(res.text).toContain('value="read" checked');
		expect(res.text).toContain('value="write" checked');
		expect(res.text).toContain('value="hardware" />');
		expect(res.text).not.toContain('value="hardware" checked');
		expect(res.text).toContain("Permissions requested by this client");
	});

	test("granting a scope the client did not request -> invalid_scope redirect", async () => {
		const { challenge } = await generatePkcePair();
		const query: Record<string, string> = {
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: "S256",
			scope: "read",
		};
		const page = await srv.get("/oauth/authorize", {
			token: user.token,
			query,
		});
		const csrf = oauthCsrfCookie(page.headers);
		const body = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: "S256",
			requested_scope: "read",
			csrf_token: csrf,
			action: "approve",
		});
		body.append("scope", "read");
		body.append("scope", "write"); // not in requested_scope
		const post = await srv.post("/oauth/authorize", {
			token: user.token,
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Cookie: `oauth_csrf=${csrf}`,
			},
			rawBody: body.toString(),
		});
		expect(post.status).toBe(302);
		const location = new URL(post.headers.get("location") ?? "");
		expect(location.searchParams.get("error")).toBe("invalid_scope");
	});

	test("approving with no scope ticked is a 400, not an empty token", async () => {
		const { challenge } = await generatePkcePair();
		const query: Record<string, string> = {
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: "S256",
		};
		const page = await srv.get("/oauth/authorize", {
			token: user.token,
			query,
		});
		const csrf = oauthCsrfCookie(page.headers);
		const post = await srv.post("/oauth/authorize", {
			token: user.token,
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Cookie: `oauth_csrf=${csrf}`,
			},
			rawBody: form({ ...query, csrf_token: csrf, action: "approve" }),
		});
		expect(post.status).toBe(400);
		expect(post.text).toContain("Select at least one");
	});

	test("scopes_supported advertises read/write/hardware but never admin", async () => {
		const res = await srv.get("/.well-known/oauth-authorization-server");
		const body = res.body as { scopes_supported: string[] };
		expect(body.scopes_supported).toEqual(["read", "write", "hardware"]);
	});
});
