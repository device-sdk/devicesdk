import { formatScopeListForWire, parseScopeList } from "../foundation/scopes";
import { hashToken } from "../foundation/tokenHash";
import type { AppContext, tableTokens } from "../types";
import { isCimdClientIdCandidate } from "./cimd/clientId";
import {
	ACCESS_TOKEN_TTL_MS,
	ACCESS_TOKEN_TTL_SECONDS,
	consumeAuthCode,
	findAuthCodeByRawCode,
	getClient,
	type OauthClient,
	oauthJsonError,
} from "./store";

/** Parses either application/x-www-form-urlencoded (required by RFC 6749) or JSON. */
async function parseTokenRequestBody(
	c: AppContext,
): Promise<Record<string, string> | null> {
	const contentType = c.req.header("Content-Type") ?? "";
	try {
		if (contentType.includes("application/json")) {
			const json = await c.req.json();
			if (typeof json !== "object" || json === null) return null;
			const out: Record<string, string> = {};
			for (const [key, value] of Object.entries(
				json as Record<string, unknown>,
			)) {
				if (typeof value === "string") out[key] = value;
			}
			return out;
		}
		const text = await c.req.text();
		const params = new URLSearchParams(text);
		const out: Record<string, string> = {};
		for (const [key, value] of params) out[key] = value;
		return out;
	} catch {
		return null;
	}
}

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/** PKCE S256 check: base64url(SHA-256(code_verifier)) === stored code_challenge. */
async function verifyPkce(
	codeVerifier: string,
	codeChallenge: string,
): Promise<boolean> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(codeVerifier),
	);
	return base64UrlEncode(new Uint8Array(digest)) === codeChallenge;
}

/**
 * POST /oauth/token - authorization_code grant only (no refresh grant; a
 * client re-runs the full OAuth flow after the 30-day access token expires).
 * RFC 6749 error/response shapes, not the `{success,result}` envelope.
 */
export async function handleTokenExchange(c: AppContext) {
	const body = await parseTokenRequestBody(c);
	if (!body) {
		return oauthJsonError(
			c,
			400,
			"invalid_request",
			"Request body could not be parsed.",
		);
	}

	if (body.grant_type !== "authorization_code") {
		return oauthJsonError(
			c,
			400,
			"unsupported_grant_type",
			'Only "authorization_code" is supported.',
		);
	}

	const {
		code,
		redirect_uri: redirectUri,
		client_id: clientId,
		code_verifier: codeVerifier,
	} = body;
	if (!code || !redirectUri || !clientId || !codeVerifier) {
		return oauthJsonError(
			c,
			400,
			"invalid_request",
			"code, redirect_uri, client_id, and code_verifier are all required.",
		);
	}
	// RFC 7636 section 4.1: code_verifier is 43..128 unreserved characters.
	if (codeVerifier.length < 43 || codeVerifier.length > 128) {
		return oauthJsonError(
			c,
			400,
			"invalid_request",
			"code_verifier must be between 43 and 128 characters.",
		);
	}

	const isCimd = isCimdClientIdCandidate(clientId);
	let client: OauthClient | null;
	if (isCimd) {
		// CIMD is resolved from the persisted client row created with the code;
		// this endpoint never re-fetches the metadata document. A persisted CIMD
		// row is rejected when the feature is disabled or the host is no longer
		// allowlisted, and there is no fallback to DCR.
		const policy = c.env.cimd.checkClientIdForUse(clientId);
		if (!policy.ok) {
			return oauthJsonError(c, 401, "invalid_client", "Unknown client_id.");
		}
		const found = await getClient(c, clientId);
		client = found && found.kind === "cimd" ? found : null;
	} else {
		const found = await getClient(c, clientId);
		client = found && found.kind === "dcr" ? found : null;
	}
	if (!client) {
		return oauthJsonError(c, 401, "invalid_client", "Unknown client_id.");
	}

	const authCode = await findAuthCodeByRawCode(c, code);
	if (!authCode) {
		return oauthJsonError(
			c,
			400,
			"invalid_grant",
			"Code is invalid, expired, or already used.",
		);
	}
	if (
		authCode.client_id !== clientId ||
		authCode.redirect_uri !== redirectUri
	) {
		return oauthJsonError(
			c,
			400,
			"invalid_grant",
			"client_id or redirect_uri does not match the authorization request.",
		);
	}
	const pkceOk = await verifyPkce(codeVerifier, authCode.code_challenge);
	if (!pkceOk) {
		return oauthJsonError(
			c,
			400,
			"invalid_grant",
			"code_verifier does not match code_challenge.",
		);
	}
	// A code minted before the scopes migration carries no scope set; there is
	// no legacy default, the client has to restart the flow.
	if (!authCode.scope) {
		return oauthJsonError(
			c,
			400,
			"invalid_grant",
			"Authorization code has no scopes. Restart the authorization flow.",
		);
	}

	// Every check passed - consume the code atomically before minting. Two
	// concurrent exchanges of the same code both reach this line; only one
	// DELETE matches the row, so only one request gets a token.
	const consumed = await consumeAuthCode(c, authCode.id);
	if (!consumed) {
		return oauthJsonError(
			c,
			400,
			"invalid_grant",
			"Code is invalid, expired, or already used.",
		);
	}

	const rawToken = crypto.randomUUID().replaceAll("-", "");
	const tokenHash = await hashToken(rawToken, c.env.config.apiTokenSecret);
	const now = Date.now();
	const description = `MCP: ${client.client_name}`.slice(0, 100);
	const scopes = parseScopeList(authCode.scope);

	await c
		.get("qb")
		.insert<tableTokens>({
			tableName: "tokens",
			data: {
				id: crypto.randomUUID(),
				user_id: authCode.user_id,
				token_hash: tokenHash,
				last_four: rawToken.slice(-4),
				created_at: now,
				managed: 1,
				description,
				scope: scopes.join(","),
				expires_at: now + ACCESS_TOKEN_TTL_MS,
			},
		})
		.execute();

	// Successful exchange: stamp the client so the janitor does not sweep an
	// actively used registration as stale.
	await c
		.get("qb")
		.raw({
			query: "UPDATE oauth_clients SET last_used_at = ?1 WHERE id = ?2",
			args: [now, client.id],
		})
		.execute();

	return c.json({
		access_token: rawToken,
		token_type: "Bearer",
		expires_in: ACCESS_TOKEN_TTL_SECONDS,
		// RFC 6749 section 5.1: scope is space-delimited, and only required when
		// it differs from what the client requested - always sending it is
		// clearer for agents and MCP clients.
		scope: formatScopeListForWire(scopes),
	});
}
