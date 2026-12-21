import type { ContentfulStatusCode } from "hono/utils/http-status";
import { hashToken } from "../foundation/tokenHash";
import type {
	AppContext,
	tableOauthAuthCodes,
	tableOauthClients,
} from "../types";
import type { CimdClientMetadata } from "./cimd/document";

export const AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const ACCESS_TOKEN_TTL_SECONDS = Math.floor(ACCESS_TOKEN_TTL_MS / 1000);

export type OauthClientKind = "dcr" | "cimd";

export interface OauthClient {
	id: string;
	client_name: string;
	redirect_uris: string[];
	created_at: number;
	kind: OauthClientKind;
}

function parseClientRow(row: tableOauthClients): OauthClient {
	let redirectUris: string[] = [];
	try {
		const parsed = JSON.parse(row.redirect_uris);
		if (Array.isArray(parsed))
			redirectUris = parsed.filter((u) => typeof u === "string");
	} catch {
		redirectUris = [];
	}
	return {
		id: row.id,
		client_name: row.client_name,
		redirect_uris: redirectUris,
		created_at: row.created_at,
		kind: row.kind === "cimd" ? "cimd" : "dcr",
	};
}

/** RFC 7591 dynamic client registration: insert a new OAuth client. */
export async function insertClient(
	c: AppContext,
	params: { clientName: string; redirectUris: string[] },
): Promise<OauthClient> {
	const id = crypto.randomUUID();
	if (id.startsWith("https://")) {
		throw new Error("DCR client IDs must never be https:// URLs");
	}
	const created_at = Date.now();
	await c
		.get("qb")
		.insert<tableOauthClients>({
			tableName: "oauth_clients",
			data: {
				id,
				client_name: params.clientName,
				redirect_uris: JSON.stringify(params.redirectUris),
				created_at,
				kind: "dcr",
			},
		})
		.execute();
	return {
		id,
		client_name: params.clientName,
		redirect_uris: params.redirectUris,
		created_at,
		kind: "dcr",
	};
}

export async function getClient(
	c: AppContext,
	clientId: string,
): Promise<OauthClient | null> {
	const res = await c
		.get("qb")
		.fetchOne<tableOauthClients>({
			tableName: "oauth_clients",
			where: { conditions: ["id = ?1"], params: [clientId] },
		})
		.execute();
	return res.results ? parseClientRow(res.results) : null;
}

/**
 * Issues a CIMD authorization code and creates/updates the minimal CIMD client
 * row in the same transaction. The client row is never written before code
 * issuance, the document itself is not persisted, and a row belonging to
 * another kind (DCR) is never overwritten.
 */
export async function issueCimdAuthCode(
	c: AppContext,
	params: {
		metadata: CimdClientMetadata;
		userId: string;
		redirectUri: string;
		codeChallenge: string;
		scope: string;
	},
): Promise<
	{ ok: true; code: string } | { ok: false; reason: "kind_conflict" }
> {
	const rawCode = crypto.randomUUID().replaceAll("-", "");
	const codeHash = await hashToken(rawCode, c.env.config.apiTokenSecret);
	const now = Date.now();
	const db = c.get("qb").db;
	const tx = db.transaction(() => {
		const existing = db
			.query("SELECT kind FROM oauth_clients WHERE id = ?1")
			.get(params.metadata.client_id) as { kind: string } | null;
		if (existing && existing.kind !== "cimd") {
			return { ok: false as const, reason: "kind_conflict" as const };
		}
		const redirectUris = JSON.stringify(params.metadata.redirect_uris);
		if (existing) {
			db.query(
				"UPDATE oauth_clients SET client_name = ?1, redirect_uris = ?2, last_used_at = ?3 WHERE id = ?4 AND kind = 'cimd'",
			).run(
				params.metadata.client_name,
				redirectUris,
				now,
				params.metadata.client_id,
			);
		} else {
			db.query(
				"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES (?1, ?2, ?3, ?4, ?5, 'cimd')",
			).run(
				params.metadata.client_id,
				params.metadata.client_name,
				redirectUris,
				now,
				now,
			);
		}
		db.query(
			"INSERT INTO oauth_auth_codes (id, code_hash, client_id, user_id, redirect_uri, code_challenge, scope, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
		).run(
			crypto.randomUUID(),
			codeHash,
			params.metadata.client_id,
			params.userId,
			params.redirectUri,
			params.codeChallenge,
			params.scope,
			now,
			now + AUTH_CODE_TTL_MS,
		);
		return { ok: true as const, code: rawCode };
	});
	return tx();
}

export interface StoredAuthCode {
	id: string;
	client_id: string;
	user_id: string;
	redirect_uri: string;
	code_challenge: string;
	/** Comma-separated scopes the user approved on the consent screen. */
	scope: string;
}

/** Mints a fresh authorization code (10 min TTL) and stores only its HMAC hash. */
export async function insertAuthCode(
	c: AppContext,
	params: {
		clientId: string;
		userId: string;
		redirectUri: string;
		codeChallenge: string;
		scope: string;
	},
): Promise<string> {
	const rawCode = crypto.randomUUID().replaceAll("-", "");
	const codeHash = await hashToken(rawCode, c.env.config.apiTokenSecret);
	const now = Date.now();
	await c
		.get("qb")
		.insert<tableOauthAuthCodes>({
			tableName: "oauth_auth_codes",
			data: {
				id: crypto.randomUUID(),
				code_hash: codeHash,
				client_id: params.clientId,
				user_id: params.userId,
				redirect_uri: params.redirectUri,
				code_challenge: params.codeChallenge,
				scope: params.scope,
				created_at: now,
				expires_at: now + AUTH_CODE_TTL_MS,
			},
		})
		.execute();
	return rawCode;
}

/**
 * Looks up an unexpired authorization code by its raw value. Does NOT delete
 * it - the token endpoint verifies PKCE + client_id + redirect_uri first and
 * only then consumes the row atomically (`consumeAuthCode`), so a legitimate
 * client that made a mistake (e.g. redirect_uri typo) can still retry within
 * the 10-minute window instead of being locked out by its own error.
 */
export async function findAuthCodeByRawCode(
	c: AppContext,
	rawCode: string,
): Promise<StoredAuthCode | null> {
	const codeHash = await hashToken(rawCode, c.env.config.apiTokenSecret);
	const res = await c
		.get("qb")
		.fetchOne<tableOauthAuthCodes>({
			tableName: "oauth_auth_codes",
			where: {
				conditions: ["code_hash = ?1", "expires_at > ?2"],
				params: [codeHash, Date.now()],
			},
		})
		.execute();
	if (!res.results) return null;
	return {
		id: res.results.id,
		client_id: res.results.client_id,
		user_id: res.results.user_id,
		redirect_uri: res.results.redirect_uri,
		code_challenge: res.results.code_challenge,
		scope: res.results.scope ?? "",
	};
}

/**
 * Atomically consumes an authorization code by row id. Must be called only
 * after every validation passed: the DELETE itself is the single-use gate, so
 * two concurrent exchanges that both validated the same code cannot both
 * succeed - exactly one DELETE reports a changed row, and the loser treats the
 * code as already used. A request that fails validation never reaches this
 * call, so a client typo does not burn the code.
 */
export async function consumeAuthCode(
	c: AppContext,
	id: string,
): Promise<boolean> {
	const res = await c.env.DB.prepare(
		"DELETE FROM oauth_auth_codes WHERE id = ?1",
	)
		.bind(id)
		.run();
	return res.meta.changes === 1;
}

/**
 * RFC 6749 / RFC 7591 error response shape - deliberately NOT the
 * `{success,error}` envelope every other endpoint uses; OAuth clients and the
 * spec expect `{ error, error_description? }`.
 */
export function oauthJsonError(
	c: AppContext,
	status: ContentfulStatusCode,
	error: string,
	description?: string,
) {
	return c.json(
		description ? { error, error_description: description } : { error },
		status,
	);
}
