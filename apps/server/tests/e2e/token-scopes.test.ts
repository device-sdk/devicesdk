import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hashToken } from "../../src/foundation/tokenHash";
import { TestServer, type TestUser } from "../harness";

let srv: TestServer;
let owner: TestUser;

interface CreatedToken {
	id: string;
	token: string;
	scopes: string[];
}

async function createToken(
	scopes?: string[],
	description?: string,
): Promise<CreatedToken> {
	const res = await srv.post("/v1/tokens", {
		token: owner.token,
		body: {
			...(scopes ? { scopes } : {}),
			...(description ? { description } : {}),
		},
	});
	expect(res.status).toBe(201);
	return (res.body as { result: CreatedToken }).result;
}

/** Inserts a `tokens` row directly, to model a row written outside the API. */
async function insertRawToken(opts: {
	userId: string;
	rawToken: string;
	scope: string | null;
}): Promise<void> {
	const tokenHash = await hashToken(
		opts.rawToken,
		srv.services.config.apiTokenSecret,
	);
	srv.db
		.query(
			"INSERT INTO tokens (id, user_id, token_hash, last_four, created_at, managed, scope) VALUES (?, ?, ?, 'raw1', ?, 0, ?)",
		)
		.run(crypto.randomUUID(), opts.userId, tokenHash, Date.now(), opts.scope);
}

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `scopes-${crypto.randomUUID()}@example.com`,
	});
});

afterAll(() => srv.stop());

describe("token scopes: creation", () => {
	test("default token is read+write", async () => {
		const created = await createToken();
		expect(created.scopes).toEqual(["read", "write"]);
	});

	test("scopes are chosen explicitly and listed back", async () => {
		const created = await createToken(["read", "hardware"], "hw token");
		expect(created.scopes).toEqual(["read", "hardware"]);

		const list = await srv.get("/v1/tokens", { token: owner.token });
		const items = (
			list.body as { result: { items: { id: string; scopes: string[] }[] } }
		).result.items;
		const mine = items.find((t) => t.id === created.id);
		expect(mine?.scopes).toEqual(["read", "hardware"]);
	});

	test("admin collapses to a single scope (it implies the rest)", async () => {
		const created = await createToken(["admin", "read"]);
		expect(created.scopes).toEqual(["admin"]);
	});

	test("unknown or empty scope lists are rejected with 400", async () => {
		const unknown = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["superuser"] },
		});
		expect(unknown.status).toBe(400);

		const empty = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: [] },
		});
		expect(empty.status).toBe(400);

		// `device` is firmware-only: users cannot mint an account token with it.
		const deviceScope = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { scopes: ["device"] },
		});
		expect(deviceScope.status).toBe(400);
	});

	test("creating tokens needs the admin scope", async () => {
		const writeToken = await createToken(["read", "write"]);
		const res = await srv.post("/v1/tokens", {
			token: writeToken.token,
			body: { description: "escalation attempt" },
		});
		expect(res.status).toBe(403);
		expect((res.body as { required: string[] }).required).toEqual(["admin"]);
	});
});

describe("token scopes: enforcement", () => {
	test("read token: GET works, mutations are refused with an actionable 403", async () => {
		const readToken = await createToken(["read"]);

		const list = await srv.get("/v1/projects", { token: readToken.token });
		expect(list.status).toBe(200);

		const create = await srv.post("/v1/projects", {
			token: readToken.token,
			body: { project_slug: "read-only-proj", name: "nope" },
		});
		expect(create.status).toBe(403);
		const body = create.body as {
			code: string;
			required: string[];
			granted: string[];
			hint: string;
		};
		expect(body.code).toBe("insufficient_scope");
		expect(body.required).toEqual(["write"]);
		expect(body.granted).toEqual(["read"]);
		expect(body.hint).toContain("write");
		expect(body.hint).toContain("Tokens");

		const www = create.headers.get("www-authenticate") ?? "";
		expect(www).toContain('error="insufficient_scope"');
		expect(www).toContain('scope="write"');
	});

	test("write token: creates a project, but deleting it needs admin", async () => {
		const writeToken = await createToken(["read", "write"]);
		const created = await srv.post("/v1/projects", {
			token: writeToken.token,
			body: { project_slug: "write-proj", name: "Write" },
		});
		expect(created.status).toBe(201);

		const del = await srv.delete("/v1/projects/write-proj", {
			token: writeToken.token,
		});
		expect(del.status).toBe(403);
		expect((del.body as { required: string[] }).required).toEqual(["admin"]);
	});

	test("hardware token: blocked from reads, allowed to reach the command route", async () => {
		const hwToken = await createToken(["hardware"]);

		const read = await srv.get("/v1/projects", { token: hwToken.token });
		expect(read.status).toBe(403);
		expect((read.body as { required: string[] }).required).toEqual(["read"]);

		// Scope check happens before device lookup; the point is that this is a
		// 404 (unknown project) and not a 403 from the scope middleware.
		const cmd = await srv.post(
			"/v1/projects/missing-proj/devices/missing-device/command",
			{ token: hwToken.token, body: { type: "reboot", payload: {} } },
		);
		expect(cmd.status).not.toBe(403);
		expect((cmd.body as { code?: string }).code).not.toBe("insufficient_scope");
	});

	test("admin token can delete projects and list tokens", async () => {
		const adminToken = await createToken(["admin"]);
		await srv.post("/v1/projects", {
			token: adminToken.token,
			body: { project_slug: "admin-proj", name: "Admin" },
		});
		const del = await srv.delete("/v1/projects/admin-proj", {
			token: adminToken.token,
		});
		expect(del.status).toBe(200);
		const tokens = await srv.get("/v1/tokens", { token: adminToken.token });
		expect(tokens.status).toBe(200);
	});

	test("dashboard session is admin", async () => {
		const created = await srv.post("/v1/projects", {
			token: owner.token,
			body: { project_slug: "session-proj", name: "Session" },
		});
		expect(created.status).toBe(201);
		const del = await srv.delete("/v1/projects/session-proj", {
			token: owner.token,
		});
		expect(del.status).toBe(200);
		const command = await srv.post(
			"/v1/projects/missing/devices/missing/command",
			{ token: owner.token, body: { type: "reboot", payload: {} } },
		);
		expect(command.status).not.toBe(403);
	});
});

describe("token scopes: credential-minting pages require a dashboard session", () => {
	async function expectSessionRequired(res: { status: number; body: unknown }) {
		expect(res.status).toBe(403);
		const body = res.body as { code: string; hint: string };
		expect(body.code).toBe("session_required");
		expect(body.hint).toContain("browser");
	}

	test("GET/POST /cli/auth refuse read and hardware tokens", async () => {
		const readToken = await createToken(["read"]);
		const hwToken = await createToken(["hardware"]);

		for (const token of [readToken.token, hwToken.token]) {
			await expectSessionRequired(await srv.get("/cli/auth", { token }));
			await expectSessionRequired(
				await srv.post("/cli/auth", {
					token,
					body: { code: "ABCD-1234", action: "approve" },
				}),
			);
		}
	});

	test("GET/POST /oauth/authorize refuse read and hardware tokens", async () => {
		const readToken = await createToken(["read"]);
		const hwToken = await createToken(["hardware"]);
		const query = {
			response_type: "code",
			client_id: "whatever",
			redirect_uri: "http://localhost:9999/cb",
			code_challenge: "x".repeat(43),
			code_challenge_method: "S256",
		};

		for (const token of [readToken.token, hwToken.token]) {
			await expectSessionRequired(
				await srv.get("/oauth/authorize", { token, query }),
			);
			await expectSessionRequired(
				await srv.post("/oauth/authorize", {
					token,
					body: { ...query, action: "approve" },
				}),
			);
		}
	});

	test("a dashboard session still reaches the CLI approval page", async () => {
		const res = await srv.get("/cli/auth", { token: owner.token });
		expect(res.status).toBe(200);
	});

	test("WebSockets enforce the route scope before upgrading", async () => {
		const readToken = await createToken(["read"]);
		const hwToken = await createToken(["hardware"]);

		const connect = await srv.get(
			"/v1/projects/p/devices/d/connect/websocket",
			{ token: readToken.token, headers: { Upgrade: "websocket" } },
		);
		expect(connect.status).toBe(403);
		expect((connect.body as { required: string[] }).required).toEqual([
			"device",
		]);

		const watch = await srv.get("/v1/projects/p/devices/d/watch", {
			token: hwToken.token,
			headers: { Upgrade: "websocket" },
		});
		expect(watch.status).toBe(403);
		expect((watch.body as { required: string[] }).required).toEqual(["read"]);
	});

	test("CORS preflight is handled before auth and still works", async () => {
		const res = await srv.request("OPTIONS", "/v1/projects", {
			headers: {
				Origin: "http://localhost:9000",
				"Access-Control-Request-Method": "GET",
			},
		});
		expect([200, 204]).toContain(res.status);
		expect(res.headers.get("access-control-allow-origin")).toBe(
			"http://localhost:9000",
		);
	});
});

describe("token scopes: legacy / scopeless credentials", () => {
	test("an API token row with no scope -> 401 token_scope_missing + hint", async () => {
		const raw = crypto.randomUUID().replaceAll("-", "");
		await insertRawToken({ userId: owner.user.id, rawToken: raw, scope: null });

		const res = await srv.get("/v1/projects", { token: raw });
		expect(res.status).toBe(401);
		const body = res.body as { code: string; hint: string };
		expect(body.code).toBe("token_scope_missing");
		expect(body.hint).toContain("Tokens");
	});

	test("CLI tokens are admin; a scopeless cli_tokens row -> 401 token_scope_missing", async () => {
		const raw = `dsdk_${crypto.randomUUID().replaceAll("-", "")}`;
		const tokenHash = await hashToken(raw, srv.services.config.apiTokenSecret);
		srv.db
			.query(
				"INSERT INTO cli_tokens (id, user_id, access_token_hash, refresh_token_hash, created_at, expires_at, scope) VALUES (?, ?, ?, ?, ?, ?, 'admin')",
			)
			.run(
				crypto.randomUUID(),
				owner.user.id,
				tokenHash,
				`refresh-${crypto.randomUUID()}`,
				Date.now(),
				Date.now() + 60_000,
			);

		const ok = await srv.get("/v1/projects", { token: raw });
		expect(ok.status).toBe(200);
		const create = await srv.post("/v1/tokens", {
			token: raw,
			body: { description: "from cli" },
		});
		expect(create.status).toBe(201);

		const legacyRaw = `dsdk_${crypto.randomUUID().replaceAll("-", "")}`;
		srv.db
			.query(
				"INSERT INTO cli_tokens (id, user_id, access_token_hash, refresh_token_hash, created_at, expires_at, scope) VALUES (?, ?, ?, ?, ?, ?, NULL)",
			)
			.run(
				crypto.randomUUID(),
				owner.user.id,
				await hashToken(legacyRaw, srv.services.config.apiTokenSecret),
				`refresh-${crypto.randomUUID()}`,
				Date.now(),
				Date.now() + 60_000,
			);
		const legacy = await srv.get("/v1/projects", { token: legacyRaw });
		expect(legacy.status).toBe(401);
		expect((legacy.body as { code: string }).code).toBe("token_scope_missing");
	});

	test("a deleted-by-migration style token (unknown hash) stays a plain invalid_token 401", async () => {
		const res = await srv.get("/v1/projects", {
			token: "deadbeefdeadbeefdeadbeefdeadbeef",
		});
		expect(res.status).toBe(401);
		expect((res.body as { code: string }).code).toBe("invalid_token");
	});
});
