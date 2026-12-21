import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hashToken } from "../../src/foundation/tokenHash";
import { runJanitor } from "../../src/janitor";
import { TestServer, type TestUser } from "../harness";
import {
	approveConsent,
	codeFromLocation,
	form,
	generatePkcePair,
	getConsent,
	hiddenValue,
} from "../helpers/cimdAuth";
import { CimdDocServer } from "../helpers/cimdE2e";

let docServer: CimdDocServer;

beforeAll(async () => {
	docServer = await new CimdDocServer().start();
});

afterAll(async () => {
	await docServer.close();
});

function startCimdServer(envOverrides: Record<string, string> = {}) {
	return TestServer.start(
		{
			PUBLIC_URL: "https://devicesdk.example.test",
			OAUTH_CIMD_ENABLED: "true",
			OAUTH_CIMD_ALLOWED_HOSTS: "*.example.test",
			...envOverrides,
		},
		{ cimd: docServer.hooks() },
	);
}

async function registerUser(srv: TestServer): Promise<TestUser> {
	return srv.register({
		email: `cimd-${crypto.randomUUID()}@example.com`,
	});
}

describe("oauth CIMD full flow (served through the injectable transport seam)", () => {
	test("consent GET/POST -> code -> token; minimal cimd row; no refetch at token endpoint", async () => {
		const path = "/flow.json";
		docServer.setDoc(
			path,
			{
				logo_uri: "https://client.example.test/logo.png",
			},
			{},
			"CIMD Flow Client",
			["http://127.0.0.1:9999/callback"],
		);
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { verifier, challenge } = await generatePkcePair();
			const clientId = docServer.url(path);
			const requestedRedirect = "http://127.0.0.1:5555/callback";

			const page = await getConsent(srv, user.token, {
				clientId,
				redirectUri: requestedRedirect,
				codeChallenge: challenge,
				state: "s1",
				scope: "read write",
			});
			expect(page.status).toBe(200);
			expect(page.headers.get("location")).toBeNull();
			expect(page.text).toContain("<h1>Authorize client.example.test</h1>");
			expect(page.text).toContain("CIMD Flow Client");
			expect(page.text).toContain("not verified");
			expect(page.text).toContain(requestedRedirect);
			expect(page.text).toContain("Loopback redirect");
			expect(page.text).toContain('name="metadata_hash"');
			expect(page.text).not.toContain("logo.png");
			expect(page.text).not.toContain("<img");

			// The minimal client row is only created when the code is issued.
			const beforeCode = srv.db
				.query("SELECT id FROM oauth_clients WHERE id = ?1")
				.get(clientId) as { id: string } | null;
			expect(beforeCode).toBeNull();

			const approval = await approveConsent(
				srv,
				user.token,
				{
					clientId,
					redirectUri: requestedRedirect,
					codeChallenge: challenge,
					state: "s1",
					scope: "read write",
				},
				page,
			);
			expect(approval.status).toBe(302);
			const location = new URL(approval.headers.get("location") ?? "");
			expect(location.origin + location.pathname).toBe(requestedRedirect);
			expect(location.searchParams.get("state")).toBe("s1");
			expect(location.searchParams.get("iss")).toBe(
				"https://devicesdk.example.test",
			);
			const code = codeFromLocation(approval.headers.get("location"));

			const row = srv.db
				.query(
					"SELECT kind, client_name, redirect_uris, created_at, last_used_at FROM oauth_clients WHERE id = ?1",
				)
				.get(clientId) as {
				kind: string;
				client_name: string;
				redirect_uris: string;
				created_at: number;
				last_used_at: number | null;
			} | null;
			expect(row).not.toBeNull();
			expect(row?.kind).toBe("cimd");
			expect(row?.client_name).toBe("CIMD Flow Client");
			expect(JSON.parse(row?.redirect_uris ?? "[]")).toEqual([
				"http://127.0.0.1:9999/callback",
			]);
			expect(row?.last_used_at ?? 0).toBeGreaterThan(0);
			expect(row?.created_at ?? 0).toBeGreaterThan(0);

			const fetchesBeforeToken = docServer.fetchCount;
			const tokenRes = await srv.post("/oauth/token", {
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				rawBody: form({
					grant_type: "authorization_code",
					code,
					redirect_uri: requestedRedirect,
					client_id: clientId,
					code_verifier: verifier,
				}),
			});
			expect(tokenRes.status).toBe(200);
			expect(docServer.fetchCount).toBe(fetchesBeforeToken);
			const tokenBody = tokenRes.body as {
				access_token: string;
				token_type: string;
				expires_in: number;
				scope: string;
			};
			expect(tokenBody.token_type).toBe("Bearer");
			expect(tokenBody.expires_in).toBe(2592000);
			expect(tokenBody.scope).toBe("read write");

			const projects = await srv.get("/v1/projects", {
				token: tokenBody.access_token,
			});
			expect(projects.status).toBe(200);
		} finally {
			await srv.stop();
		}
	});
});

describe("oauth CIMD consent presentation", () => {
	test("shows hostname prominently, escapes client_name as unverified, warns on loopback, no logos", async () => {
		const path = "/display.json";
		const rawName = 'Evil <script>alert(1)</script> & "Co"';
		docServer.setDoc(
			path,
			{ logo_uri: "https://client.example.test/logo.png" },
			{},
			rawName,
			["http://[::1]:9999/callback"],
		);
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const page = await getConsent(srv, user.token, {
				clientId: docServer.url(path),
				redirectUri: "http://[::1]:5555/callback",
				codeChallenge: challenge,
			});
			expect(page.status).toBe(200);
			expect(page.text).toContain("client.example.test");
			expect(page.text).toContain(
				"Evil &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;",
			);
			expect(page.text).not.toContain("<script>alert(1)</script>");
			expect(page.text).toContain("not verified");
			expect(page.text).toContain("Loopback redirect");
			expect(page.text).toContain("[::1]:5555");
			expect(page.text).not.toContain("logo.png");
			expect(page.text).not.toContain("<img");
		} finally {
			await srv.stop();
		}
	});
});

describe("oauth CIMD metadata revalidation", () => {
	test("metadata changed between GET and POST requires a fresh consent", async () => {
		const path = "/change.json";
		docServer.setDoc(path, {}, {}, "Before Name");
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const clientId = docServer.url(path);
			const redirectUri = "http://127.0.0.1:9999/callback";
			const params = {
				clientId,
				redirectUri,
				codeChallenge: challenge,
				state: "change-state",
			};
			const page = await getConsent(srv, user.token, params);
			expect(page.status).toBe(200);
			expect(page.text).toContain("Before Name");
			const firstHash = hiddenValue(page.text, "metadata_hash");
			expect(firstHash).toBeTruthy();

			docServer.setDoc(path, {}, {}, "After Name");

			const stalePost = await approveConsent(srv, user.token, params, page);
			expect(stalePost.status).toBe(409);
			expect(stalePost.headers.get("location")).toBeNull();
			expect(stalePost.text).toContain("Client metadata changed");
			expect(stalePost.text).toContain("After Name");
			const newHash = hiddenValue(stalePost.text, "metadata_hash");
			expect(newHash).toBeTruthy();
			expect(newHash).not.toBe(firstHash);
			const rows = srv.db
				.query("SELECT id FROM oauth_auth_codes WHERE client_id = ?1")
				.all(clientId) as { id: string }[];
			expect(rows).toEqual([]);

			const approved = await approveConsent(srv, user.token, params, stalePost);
			expect(approved.status).toBe(302);
			const code = codeFromLocation(approved.headers.get("location"));
			expect(code.length).toBeGreaterThan(10);
			const row = srv.db
				.query("SELECT kind, client_name FROM oauth_clients WHERE id = ?1")
				.get(clientId) as { kind: string; client_name: string } | null;
			expect(row).toEqual({ kind: "cimd", client_name: "After Name" });
		} finally {
			await srv.stop();
		}
	});

	test("invalid or failed metadata renders an error page without redirect and logs safely", async () => {
		const badPath = "/bad-secret.json";
		docServer.setDoc(badPath, { client_secret: "leaked" });
		const failPath = "/fail-500.json";
		docServer.setRaw(failPath, { status: 500, body: "boom" });
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const bad = await getConsent(srv, user.token, {
				clientId: docServer.url(badPath),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
			});
			expect(bad.status).toBe(400);
			expect(bad.headers.get("location")).toBeNull();
			expect(bad.text).toContain("Error");

			const failed = await getConsent(srv, user.token, {
				clientId: docServer.url(failPath),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
			});
			expect(failed.status).toBe(502);
			expect(failed.headers.get("location")).toBeNull();
			expect(failed.text).toContain("Error");

			const parseCimdLogLines = async () => {
				const logText = await Bun.file(srv.services.config.logFile).text();
				return logText
					.split("\n")
					.filter((line) => line.includes("OAuth CIMD request failed"))
					.map((line) => JSON.parse(line) as Record<string, unknown>);
			};
			let lines: Record<string, unknown>[] = [];
			const logDeadline = Date.now() + 2000;
			while (Date.now() < logDeadline) {
				lines = await parseCimdLogLines();
				if (
					lines.some((line) => line.category === "forbidden_secret") &&
					lines.some((line) => line.category === "http_status")
				) {
					break;
				}
				await Bun.sleep(25);
			}
			const secretLine = lines.find(
				(line) => line.category === "forbidden_secret",
			);
			expect(secretLine?.hostname).toBe("client.example.test");
			expect(typeof secretLine?.requestId).toBe("string");
			expect(JSON.stringify(secretLine)).not.toContain(badPath);
			expect(JSON.stringify(secretLine)).not.toContain("client.example.test/");
			const failLine = lines.find((line) => line.category === "http_status");
			expect(failLine?.hostname).toBe("client.example.test");
			expect(typeof failLine?.requestId).toBe("string");
			expect(JSON.stringify(failLine)).not.toContain(failPath);
		} finally {
			await srv.stop();
		}
	});
});

describe("oauth CIMD allowlist and persistence guards", () => {
	test("rejects hosts outside the allowlist before fetching", async () => {
		docServer.setDoc("/allow.json");
		const srv = await startCimdServer({
			OAUTH_CIMD_ALLOWED_HOSTS: "*.example.test",
		});
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const allowed = await getConsent(srv, user.token, {
				clientId: docServer.url("/allow.json"),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
			});
			expect(allowed.status).toBe(200);

			const before = docServer.resolverCalls;
			for (const clientId of [
				"https://example.test/allow.json",
				"https://badexample.test/allow.json",
				"https://client.example.test.evil.test/allow.json",
			]) {
				const res = await getConsent(srv, user.token, {
					clientId,
					redirectUri: "http://127.0.0.1:9999/callback",
					codeChallenge: challenge,
				});
				expect({ clientId, status: res.status }).toEqual({
					clientId,
					status: 400,
				});
				expect(res.headers.get("location")).toBeNull();
			}
			expect(docServer.resolverCalls).toBe(before);
		} finally {
			await srv.stop();
		}
	});

	test("never falls back to DCR and never overwrites a DCR row with a CIMD client", async () => {
		const collisionPath = "/collision.json";
		docServer.setDoc(collisionPath, {}, {}, "CIMD Name");
		const missingPath = "/missing-cimd.json";
		docServer.docs.delete(missingPath);
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const collisionId = docServer.url(collisionPath);
			const missingId = docServer.url(missingPath);
			const redirectUri = "http://127.0.0.1:9999/callback";
			const now = Date.now();
			for (const id of [collisionId, missingId]) {
				srv.db.run(
					"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, 'dcr')",
					[id, "DCR Name", JSON.stringify([redirectUri]), now, now],
				);
			}

			// Metadata fetch failure must not fall back to the DCR row.
			const failed = await getConsent(srv, user.token, {
				clientId: missingId,
				redirectUri,
				codeChallenge: challenge,
			});
			expect(failed.status).toBe(502);
			expect(failed.headers.get("location")).toBeNull();
			expect(failed.text).not.toContain("DCR Name");

			// Valid CIMD metadata is shown, but code issuance refuses to overwrite
			// the existing DCR row.
			const page = await getConsent(srv, user.token, {
				clientId: collisionId,
				redirectUri,
				codeChallenge: challenge,
			});
			expect(page.status).toBe(200);
			expect(page.text).toContain("CIMD Name");
			expect(page.text).not.toContain("DCR Name");
			const approval = await approveConsent(
				srv,
				user.token,
				{ clientId: collisionId, redirectUri, codeChallenge: challenge },
				page,
			);
			expect(approval.status).toBe(400);
			expect(approval.headers.get("location")).toBeNull();
			const row = srv.db
				.query("SELECT kind, client_name FROM oauth_clients WHERE id = ?1")
				.get(collisionId) as { kind: string; client_name: string } | null;
			expect(row).toEqual({ kind: "dcr", client_name: "DCR Name" });
			const codes = srv.db
				.query("SELECT id FROM oauth_auth_codes WHERE client_id = ?1")
				.all(collisionId) as { id: string }[];
			expect(codes).toEqual([]);
		} finally {
			await srv.stop();
		}
	});
});

describe("oauth CIMD cache, invalidation and rate limits", () => {
	test("uses max-age cache, refetches no-store, and rechecks the allowlist on cache hits", async () => {
		docServer.setDoc(
			"/cache.json",
			{},
			{ "cache-control": "max-age=60" },
			"Cached One",
		);
		docServer.setDoc(
			"/nostore.json",
			{},
			{ "cache-control": "no-store" },
			"No Store One",
		);
		const srv = await startCimdServer();
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const params = {
				clientId: docServer.url("/cache.json"),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
			};
			const startFetches = docServer.fetchCount;
			const first = await getConsent(srv, user.token, params);
			expect(first.status).toBe(200);
			expect(first.text).toContain("Cached One");
			expect(docServer.fetchCount).toBe(startFetches + 1);

			docServer.setDoc(
				"/cache.json",
				{},
				{ "cache-control": "max-age=60" },
				"Cached Two",
			);
			const cached = await getConsent(srv, user.token, params);
			expect(cached.status).toBe(200);
			expect(cached.text).toContain("Cached One");
			expect(docServer.fetchCount).toBe(startFetches + 1);

			srv.services.config.oauthCimd.allowedHosts = [];
			const blocked = await getConsent(srv, user.token, params);
			expect(blocked.status).toBe(400);
			expect(blocked.headers.get("location")).toBeNull();
			expect(docServer.fetchCount).toBe(startFetches + 1);
			srv.services.config.oauthCimd.allowedHosts = ["*.example.test"];

			const noStoreParams = {
				clientId: docServer.url("/nostore.json"),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
			};
			const ns1 = await getConsent(srv, user.token, noStoreParams);
			expect(ns1.text).toContain("No Store One");
			docServer.setDoc(
				"/nostore.json",
				{},
				{ "cache-control": "no-store" },
				"No Store Two",
			);
			const ns2 = await getConsent(srv, user.token, noStoreParams);
			expect(ns2.text).toContain("No Store Two");
		} finally {
			await srv.stop();
		}
	});

	test("rate limits by source IP with 429 error page and Retry-After", async () => {
		docServer.setDoc("/rate.json", {}, {}, "Rate Client");
		const srv = await startCimdServer({
			OAUTH_CIMD_RATE_PER_IP_PER_MIN: "2",
		});
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const params = {
				clientId: docServer.url("/rate.json"),
				redirectUri: "http://127.0.0.1:9999/callback",
				codeChallenge: challenge,
				headers: { "X-Forwarded-For": "127.0.0.9" },
			};
			expect((await getConsent(srv, user.token, params)).status).toBe(200);
			expect((await getConsent(srv, user.token, params)).status).toBe(200);
			const limited = await getConsent(srv, user.token, params);
			expect(limited.status).toBe(429);
			expect(limited.headers.get("location")).toBeNull();
			expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
			expect(limited.text).toContain("Error");

			const otherIp = await getConsent(srv, user.token, {
				...params,
				headers: { "X-Forwarded-For": "127.0.0.10" },
			});
			expect(otherIp.status).toBe(200);
		} finally {
			await srv.stop();
		}
	});

	test("flag disabled rejects CIMD client_ids and persisted CIMD rows without DCR fallback", async () => {
		docServer.setDoc("/disabled.json");
		const srv = await TestServer.start({}, { cimd: docServer.hooks() });
		try {
			const user = await registerUser(srv);
			const { challenge } = await generatePkcePair();
			const clientId = docServer.url("/disabled.json");
			const redirectUri = "http://127.0.0.1:9999/callback";
			const resolverBefore = docServer.resolverCalls;
			const res = await getConsent(srv, user.token, {
				clientId,
				redirectUri,
				codeChallenge: challenge,
			});
			expect(res.status).toBe(400);
			expect(res.headers.get("location")).toBeNull();
			expect(docServer.resolverCalls).toBe(resolverBefore);

			const metadata = await srv.get("/.well-known/oauth-authorization-server");
			const metaBody = metadata.body as Record<string, unknown>;
			expect(metaBody.issuer).toBe(srv.baseUrl);
			expect(metaBody.client_id_metadata_document_supported).toBeUndefined();
			expect(
				metaBody.authorization_response_iss_parameter_supported,
			).toBeUndefined();
			expect(metaBody.registration_endpoint).toBe(
				`${srv.baseUrl}/oauth/register`,
			);
			const resource = await srv.get("/.well-known/oauth-protected-resource");
			expect((resource.body as Record<string, unknown>).resource).toBe(
				`${srv.baseUrl}/mcp`,
			);

			// A persisted CIMD row and code must not be accepted while disabled,
			// and must not fall back to a DCR lookup.
			const now = Date.now();
			srv.db.run(
				"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, 'cimd')",
				[clientId, "Persisted CIMD", JSON.stringify([redirectUri]), now, now],
			);
			const rawCode = "persisted-code-123";
			const codeHash = await hashToken(
				rawCode,
				srv.services.config.apiTokenSecret,
			);
			srv.db.run(
				"INSERT INTO oauth_auth_codes (id, code_hash, client_id, user_id, redirect_uri, code_challenge, scope, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
				[
					"persisted-code-row",
					codeHash,
					clientId,
					user.user.id,
					redirectUri,
					"a".repeat(43),
					"read write",
					now,
					now + 600_000,
				],
			);
			const persistedAuthorize = await getConsent(srv, user.token, {
				clientId,
				redirectUri,
				codeChallenge: challenge,
			});
			expect(persistedAuthorize.status).toBe(400);
			expect(persistedAuthorize.headers.get("location")).toBeNull();
			expect(docServer.resolverCalls).toBe(resolverBefore);
			const token = await srv.post("/oauth/token", {
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				rawBody: form({
					grant_type: "authorization_code",
					code: rawCode,
					redirect_uri: redirectUri,
					client_id: clientId,
					code_verifier: "v".repeat(43),
				}),
			});
			expect(token.status).toBe(401);
			expect((token.body as { error: string }).error).toBe("invalid_client");
		} finally {
			await srv.stop();
		}
	});

	test("janitor keeps a stale CIMD client while it has a valid authorization code", async () => {
		const srv = await startCimdServer();
		try {
			const now = Date.now();
			const staleMs = 200 * 24 * 60 * 60 * 1000;
			srv.db.run(
				"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, 'cimd')",
				[
					"https://client.example.test/janitor",
					"Stale CIMD",
					"[]",
					now - staleMs,
					now - staleMs,
				],
			);
			srv.db.run(
				"INSERT INTO oauth_auth_codes (id, code_hash, client_id, user_id, redirect_uri, code_challenge, scope, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
				[
					"janitor-code",
					"janitor-hash",
					"https://client.example.test/janitor",
					"user-janitor",
					"http://127.0.0.1/cb",
					"a".repeat(43),
					"read",
					now,
					now + 600_000,
				],
			);
			runJanitor(srv.services.qb);
			const kept = srv.db
				.query("SELECT id FROM oauth_clients WHERE id = ?1")
				.get("https://client.example.test/janitor") as { id: string } | null;
			expect(kept?.id).toBe("https://client.example.test/janitor");
			srv.db.run(
				"UPDATE oauth_auth_codes SET expires_at = ?1 WHERE id = 'janitor-code'",
				[now - 1000],
			);
			runJanitor(srv.services.qb);
			const gone = srv.db
				.query("SELECT id FROM oauth_clients WHERE id = ?1")
				.get("https://client.example.test/janitor") as { id: string } | null;
			expect(gone).toBeNull();
		} finally {
			await srv.stop();
		}
	});
});
