import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { TestServer, type TestUser } from "../harness";
import {
	approveConsent,
	codeFromLocation,
	form,
	generatePkcePair,
	getConsent,
} from "../helpers/cimdAuth";
import { CimdDocServer } from "../helpers/cimdE2e";

let docServer: CimdDocServer;

beforeAll(async () => {
	docServer = await new CimdDocServer().start();
});

afterAll(async () => {
	await docServer.close();
});

async function registerUser(srv: TestServer): Promise<TestUser> {
	return srv.register({
		email: `cimd-meta-${crypto.randomUUID()}@example.com`,
	});
}

async function registerDcrClient(
	srv: TestServer,
	redirectUri = "http://localhost:9999/cb",
): Promise<{
	client_id: string;
	client_name: string;
	redirect_uris: string[];
}> {
	const res = await srv.post("/oauth/register", {
		body: {
			client_name: "DCR regression client",
			redirect_uris: [redirectUri],
		},
	});
	expect(res.status).toBe(201);
	return res.body as {
		client_id: string;
		client_name: string;
		redirect_uris: string[];
	};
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

describe("oauth CIMD metadata and RFC 9207 iss", () => {
	test("CIMD enabled with https PUBLIC_URL advertises both capabilities on the canonical issuer", async () => {
		const srv = await TestServer.start(
			{
				PUBLIC_URL: "https://devicesdk.example.test",
				OAUTH_CIMD_ENABLED: "true",
				OAUTH_CIMD_ALLOWED_HOSTS: "*.example.test",
			},
			{ cimd: docServer.hooks() },
		);
		try {
			const metadata = await srv.get("/.well-known/oauth-authorization-server");
			const body = metadata.body as Record<string, unknown>;
			expect(body.issuer).toBe("https://devicesdk.example.test");
			expect(body.authorization_endpoint).toBe(
				"https://devicesdk.example.test/oauth/authorize",
			);
			expect(body.token_endpoint).toBe(
				"https://devicesdk.example.test/oauth/token",
			);
			expect(body.registration_endpoint).toBe(
				"https://devicesdk.example.test/oauth/register",
			);
			expect(body.client_id_metadata_document_supported).toBe(true);
			expect(body.authorization_response_iss_parameter_supported).toBe(true);

			const resource = await srv.get("/.well-known/oauth-protected-resource");
			const resourceBody = resource.body as Record<string, unknown>;
			expect(resourceBody.resource).toBe("https://devicesdk.example.test/mcp");
			expect(resourceBody.authorization_servers).toEqual([
				"https://devicesdk.example.test",
			]);

			// The /mcp 401 advertises discovery on the canonical issuer too.
			const mcp = await srv.post("/mcp", {
				body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
			});
			expect(mcp.status).toBe(401);
			expect(mcp.headers.get("www-authenticate") ?? "").toContain(
				"https://devicesdk.example.test/.well-known/oauth-protected-resource",
			);
		} finally {
			await srv.stop();
		}
	});

	test("DCR regression with CIMD enabled: register/flow/token still work, iss on success and error, CIMD error has iss", async () => {
		docServer.setDoc("/err.json");
		const srv = await TestServer.start(
			{
				PUBLIC_URL: "https://devicesdk.example.test",
				OAUTH_CIMD_ENABLED: "true",
				OAUTH_CIMD_ALLOWED_HOSTS: "*.example.test",
			},
			{ cimd: docServer.hooks() },
		);
		try {
			const user = await registerUser(srv);
			const redirectUri = "http://localhost:9999/cb";
			const client = await registerDcrClient(srv, redirectUri);
			expect(client.client_id.startsWith("https://")).toBe(false);

			const { verifier, challenge } = await generatePkcePair();
			const params = {
				clientId: client.client_id,
				redirectUri,
				codeChallenge: challenge,
				state: "dcr-state",
			};
			const page = await getConsent(srv, user.token, params);
			expect(page.status).toBe(200);
			const approved = await approveConsent(srv, user.token, params, page);
			expect(approved.status).toBe(302);
			const location = new URL(approved.headers.get("location") ?? "");
			expect(location.searchParams.get("iss")).toBe(
				"https://devicesdk.example.test",
			);
			expect(location.searchParams.get("state")).toBe("dcr-state");
			const code = codeFromLocation(approved.headers.get("location"));
			const tokenRes = await exchangeCode(srv, {
				code,
				redirectUri,
				clientId: client.client_id,
				codeVerifier: verifier,
			});
			expect(tokenRes.status).toBe(200);
			const row = srv.db
				.query("SELECT kind FROM oauth_clients WHERE id = ?1")
				.get(client.client_id) as { kind: string } | null;
			expect(row?.kind).toBe("dcr");

			// DCR authorization error redirect carries iss too.
			const dcrError = await getConsent(srv, user.token, {
				clientId: client.client_id,
				redirectUri,
				codeChallenge: challenge,
				scope: "read admin",
			});
			expect(dcrError.status).toBe(302);
			const dcrErrorLocation = new URL(dcrError.headers.get("location") ?? "");
			expect(dcrErrorLocation.searchParams.get("error")).toBe("invalid_scope");
			expect(dcrErrorLocation.searchParams.get("iss")).toBe(
				"https://devicesdk.example.test",
			);

			// CIMD authorization error redirect also carries iss.
			const cimdError = await srv.get("/oauth/authorize", {
				token: user.token,
				query: {
					response_type: "token",
					client_id: docServer.url("/err.json"),
					redirect_uri: "http://127.0.0.1:9999/callback",
					code_challenge: challenge,
					code_challenge_method: "S256",
				},
			});
			expect(cimdError.status).toBe(302);
			const cimdErrorLocation = new URL(
				cimdError.headers.get("location") ?? "",
			);
			expect(cimdErrorLocation.searchParams.get("error")).toBe(
				"unsupported_response_type",
			);
			expect(cimdErrorLocation.searchParams.get("iss")).toBe(
				"https://devicesdk.example.test",
			);
		} finally {
			await srv.stop();
		}
	});

	test("PUBLIC_URL https with CIMD disabled still emits iss and speaks RFC 9207", async () => {
		const srv = await TestServer.start({
			PUBLIC_URL: "https://canonical.example.test",
		});
		try {
			const metadata = await srv.get("/.well-known/oauth-authorization-server");
			const body = metadata.body as Record<string, unknown>;
			expect(body.issuer).toBe("https://canonical.example.test");
			expect(body.authorization_response_iss_parameter_supported).toBe(true);
			expect(body.client_id_metadata_document_supported).toBeUndefined();
			expect(body.registration_endpoint).toBe(
				"https://canonical.example.test/oauth/register",
			);
			const resource = await srv.get("/.well-known/oauth-protected-resource");
			expect(
				(resource.body as Record<string, unknown>).authorization_servers,
			).toEqual(["https://canonical.example.test"]);

			const user = await registerUser(srv);
			const client = await registerDcrClient(srv);
			const { challenge } = await generatePkcePair();
			const params = {
				clientId: client.client_id,
				redirectUri: "http://localhost:9999/cb",
				codeChallenge: challenge,
			};
			const page = await getConsent(srv, user.token, params);
			const approved = await approveConsent(srv, user.token, params, page);
			expect(approved.status).toBe(302);
			expect(
				new URL(approved.headers.get("location") ?? "").searchParams.get("iss"),
			).toBe("https://canonical.example.test");
			expect(
				new URL(approved.headers.get("location") ?? "").searchParams.get(
					"code",
				),
			).toBeTruthy();

			const errorRedirect = await getConsent(srv, user.token, {
				clientId: client.client_id,
				redirectUri: "http://localhost:9999/cb",
				codeChallenge: challenge,
				scope: "read admin",
			});
			expect(errorRedirect.status).toBe(302);
			const errorLocation = new URL(
				errorRedirect.headers.get("location") ?? "",
			);
			expect(errorLocation.searchParams.get("error")).toBe("invalid_scope");
			expect(errorLocation.searchParams.get("iss")).toBe(
				"https://canonical.example.test",
			);
		} finally {
			await srv.stop();
		}
	});

	test("without https PUBLIC_URL there is no iss and no capability announcement", async () => {
		const srv = await TestServer.start({});
		try {
			const metadata = await srv.get("/.well-known/oauth-authorization-server");
			const body = metadata.body as Record<string, unknown>;
			expect(body.issuer).toBe(srv.baseUrl);
			expect(
				body.authorization_response_iss_parameter_supported,
			).toBeUndefined();
			expect(body.client_id_metadata_document_supported).toBeUndefined();
			const resource = await srv.get("/.well-known/oauth-protected-resource");
			expect(
				(resource.body as Record<string, unknown>).authorization_servers,
			).toEqual([srv.baseUrl]);

			const user = await registerUser(srv);
			const client = await registerDcrClient(srv);
			const { challenge } = await generatePkcePair();
			const params = {
				clientId: client.client_id,
				redirectUri: "http://localhost:9999/cb",
				codeChallenge: challenge,
			};
			const page = await getConsent(srv, user.token, params);
			const approved = await approveConsent(srv, user.token, params, page);
			expect(approved.status).toBe(302);
			const successLocation = new URL(approved.headers.get("location") ?? "");
			expect(successLocation.searchParams.has("iss")).toBe(false);
			expect(successLocation.searchParams.get("code")).toBeTruthy();

			const errorRedirect = await getConsent(srv, user.token, {
				clientId: client.client_id,
				redirectUri: "http://localhost:9999/cb",
				codeChallenge: challenge,
				scope: "read admin",
			});
			expect(errorRedirect.status).toBe(302);
			expect(
				new URL(errorRedirect.headers.get("location") ?? "").searchParams.has(
					"iss",
				),
			).toBe(false);
		} finally {
			await srv.stop();
		}
	});

	test("http PUBLIC_URL is not a canonical https issuer and does not enable iss", async () => {
		const srv = await TestServer.start({
			PUBLIC_URL: "http://public.example.test",
		});
		try {
			const metadata = await srv.get("/.well-known/oauth-authorization-server");
			const body = metadata.body as Record<string, unknown>;
			expect(body.issuer).toBe(srv.baseUrl);
			expect(
				body.authorization_response_iss_parameter_supported,
			).toBeUndefined();
			const user = await registerUser(srv);
			const client = await registerDcrClient(srv);
			const { challenge } = await generatePkcePair();
			const params = {
				clientId: client.client_id,
				redirectUri: "http://localhost:9999/cb",
				codeChallenge: challenge,
			};
			const page = await getConsent(srv, user.token, params);
			const approved = await approveConsent(srv, user.token, params, page);
			expect(approved.status).toBe(302);
			expect(
				new URL(approved.headers.get("location") ?? "").searchParams.has("iss"),
			).toBe(false);
		} finally {
			await srv.stop();
		}
	});
});
