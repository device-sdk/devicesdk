import type { Next } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { FetchTypes } from "workers-qb";
import type { AppContext, tableUser, tableUserSessions } from "../types";
import { SESSION_COOKIE_NAME, SESSION_DURATION_MS } from "./consts";
import { requestUsesHttps } from "./https";
import { logger } from "./logger";
import { matchRouteScope } from "./routeScopes";
import {
	hasScope,
	parseScopeList,
	type RequestAuth,
	type Scope,
	scopeHint,
} from "./scopes";
import { hashToken } from "./tokenHash";

export function getToken(c: AppContext): null | string {
	const authHeader = c.req.header("Authorization");
	const authCookie = getCookie(c, SESSION_COOKIE_NAME);

	if (authHeader) {
		// RFC 7235 scheme syntax: whitespace between the scheme and the
		// credentials is required, so "Bearerfoo" is not a bearer credential.
		const match = authHeader.match(/^Bearer\s+(\S+)$/i);
		if (!match) return null;
		return match[1];
	}

	if (!authCookie) {
		return null;
	}

	return authCookie;
}

/** Random opaque session token (hex). */
export function generateSessionToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(
	c: AppContext,
	userId: string,
): Promise<{ token: string; expiresAt: number }> {
	const now = Date.now();
	const expiresAt = now + SESSION_DURATION_MS;
	const rawToken = generateSessionToken();
	// Store only an HMAC-SHA256 hash, like CLI and API tokens, so a database
	// dump cannot be replayed as live sessions. The raw token only ever lives
	// in the user's cookie.
	const tokenHash = await hashToken(rawToken, c.env.config.apiTokenSecret);
	const session = await c
		.get("qb")
		.insert<tableUserSessions>({
			tableName: "user_sessions",
			data: {
				user_id: userId,
				token: tokenHash,
				expires_at: expiresAt,
				created_at: now,
			},
			returning: "*",
		})
		.execute();

	if (!session.results) {
		throw new Error("unable to create a new user session");
	}
	return { token: rawToken, expiresAt };
}

export function setSessionCookie(
	c: AppContext,
	token: string,
	expiresAt: number,
): void {
	// Host-only cookie (no Domain attribute) - the dashboard is served from
	// the same origin as the API on a self-hosted server. Secure is opt-in
	// via SECURE_COOKIES because most home installs run plain HTTP on a LAN.
	setCookie(c, SESSION_COOKIE_NAME, token, {
		httpOnly: true,
		expires: new Date(expiresAt),
		sameSite: "Lax",
		secure: c.env.config.secureCookies,
		path: "/",
	});
}

export function clearSessionCookie(c: AppContext): void {
	setCookie(c, SESSION_COOKIE_NAME, "", {
		httpOnly: true,
		expires: new Date(0),
		sameSite: "Lax",
		secure: c.env.config.secureCookies,
		path: "/",
	});
}

function getLoginRedirectUrl(returnUrl: string, c: AppContext): string {
	// In local dev the dashboard runs on the quasar dev server; on a real
	// install it's served same-origin by this server.
	const dashboardBase = c.env.ENV === "local" ? "http://localhost:9000" : "";

	// Only pass through same-host return URLs to prevent open redirects.
	let safeReturnUrl = "";
	try {
		const parsed = new URL(returnUrl);
		const requestHost = new URL(c.req.url).hostname;
		if (parsed.hostname === requestHost || parsed.hostname === "localhost") {
			safeReturnUrl = returnUrl;
		}
	} catch {
		if (returnUrl.startsWith("/")) {
			safeReturnUrl = `${dashboardBase}${returnUrl}`;
		}
	}

	if (safeReturnUrl) {
		return `${dashboardBase}/login?redirect_uri=${encodeURIComponent(safeReturnUrl)}`;
	}
	return `${dashboardBase}/login`;
}

export async function cliAuthUser(c: AppContext, next: Next) {
	const response = await resolveAuthentication(c);

	// Unauthenticated browsers should land on the dashboard login page; every
	// other failure mode below is a deliberate refusal (not a redirect).
	if (response instanceof Response) {
		if (response.status === 401) {
			return c.redirect(getLoginRedirectUrl(c.req.url, c));
		}
		return response;
	}

	// A device token can never approve credentials (the device is a leaf).
	if (c.get("auth")?.kind === "device") {
		return deviceTokenDenied(c);
	}

	// Approving a CLI login or an OAuth consent grants admin / new token
	// scopes, so only a real dashboard session may do it. Every other
	// credential is a Bearer API/OAuth/CLI token that must never mint a
	// broader credential - otherwise a read or hardware token could escalate
	// itself to admin through this page.
	if (c.get("auth")?.kind !== "session") {
		return c.json(
			{
				success: false,
				error:
					"Approving CLI logins or OAuth consents requires a dashboard session.",
				code: "session_required",
				hint: "Open the URL in a browser signed in to the DeviceSDK dashboard. API, OAuth, CLI and device tokens cannot approve credentials.",
				docs: "https://docs.devicesdk.com/concepts/auth/",
			},
			403,
		);
	}

	await next();
}

/**
 * Wraps authenticateUser for the /mcp endpoint: on a 401, adds a
 * `WWW-Authenticate` header pointing MCP clients at the OAuth
 * protected-resource metadata document so they start OAuth discovery
 * automatically instead of just failing. Session-cookie auth also passing
 * this check through to /mcp is harmless (same-origin browser only); no
 * attempt is made to exclude it.
 */
export async function mcpAuth(c: AppContext, next: Next) {
	const response = await resolveAuthentication(c);

	if (response instanceof Response) {
		if (response.status === 401) {
			// Discovery can only help over HTTPS (or loopback). On plain HTTP
			// LAN, advertising resource_metadata would send MCP clients into an
			// OAuth flow that is refused - point them at static Bearer tokens
			// instead by announcing the bare scheme.
			const origin = c.env?.config?.httpsIssuer ?? new URL(c.req.url).origin;
			const www = requestUsesHttps(c)
				? `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`
				: "Bearer";
			const headers = new Headers(response.headers);
			headers.set("WWW-Authenticate", www);
			return new Response(response.body, { status: 401, headers });
		}
		return response;
	}

	// Firmware credentials are device-bound leaf tokens: they may only open
	// their own device WebSocket, never the MCP surface.
	if (c.get("auth")?.kind === "device") {
		return deviceTokenDenied(c);
	}

	await next();
}

/**
 * 401 for a token row that predates scopes (or was written outside the API).
 * There is no legacy path that grants a default scope set: the caller has to
 * mint a new credential.
 */
function missingScopesResponse() {
	return Response.json(
		{
			success: false,
			error:
				"Token has no scopes. Tokens issued before the scopes upgrade were invalidated.",
			code: "token_scope_missing",
			hint:
				"Create a new API token on the dashboard's API Tokens page (choose its scopes), " +
				"or run `devicesdk login` for a CLI token. OAuth clients must restart the " +
				"authorization flow.",
			docs: "https://docs.devicesdk.com/errors/token_scope_missing/",
		},
		{ status: 401 },
	);
}

function setAuth(c: AppContext, auth: RequestAuth): boolean {
	if (auth.scopes.length === 0) return false;
	c.set("auth", auth);
	return true;
}

/**
 * 403 for a firmware credential used outside its own device WebSocket. A
 * device token is a leaf by design: it can never read the account, command
 * hardware, download firmware or rotate another token.
 */
export function deviceTokenDenied(c: AppContext) {
	return c.json(
		{
			success: false,
			error: "Device tokens can only connect their own device WebSocket.",
			code: "device_token_scope",
			required: ["device"],
			hint:
				"Download this device's firmware again (or rotate its token) and reflash it. " +
				"Account operations need a dashboard session, API token or CLI token.",
			docs: "https://docs.devicesdk.com/errors/device_token_scope/",
		},
		403,
	);
}

/**
 * Route-level scope enforcement (plans/016 F1.1). Mounted after
 * authenticateUser on /v1/*: every route resolves to exactly one required
 * scope through the central table in routeScopes.ts. Fails closed when a route
 * has no declared scope so a forgotten endpoint cannot become world-writable.
 */
export async function authorizeRequestScope(c: AppContext, next: Next) {
	const rule = matchRouteScope(c.req.method, c.req.path);

	if (!rule) {
		logger.error(
			new Error("Undeclared route scope"),
			"Route has no declared scope",
			{ method: c.req.method, path: c.req.path },
		);
		return c.json(
			{
				success: false,
				error: "This route has no declared token scope; refusing the request.",
				code: "route_scope_undeclared",
			},
			403,
		);
	}

	if (rule.policy === "public") return next();

	const auth = c.get("auth");
	if (!auth) {
		// authenticateUser always sets `auth` on success; treat a missing value
		// as unauthenticated rather than assuming a permissive default.
		return Response.json(
			{
				success: false,
				error: "Missing credentials.",
				code: "missing_credentials",
			},
			{ status: 401 },
		);
	}

	// Device credentials are single-purpose: the only route they may reach is
	// a device WebSocket. The handler additionally checks that the resolved
	// device is the one the token is bound to (slugs vs UUIDs).
	if (auth.kind === "device") {
		if (rule.policy !== "device") {
			return deviceTokenDenied(c);
		}
		await next();
		return;
	}

	if (!hasScope(auth.scopes, rule.policy)) {
		return insufficientScopeResponse(c, rule.policy, auth);
	}

	await next();
}

function insufficientScopeResponse(
	c: AppContext,
	required: Scope,
	auth: RequestAuth,
) {
	const origin = c.env?.config?.httpsIssuer ?? new URL(c.req.url).origin;
	// RFC 6750 section 3.1: `scope` is the space-delimited set of scopes needed
	// for this request; `resource_metadata` lets MCP/OAuth clients rediscover
	// how to obtain a broader token.
	c.header(
		"WWW-Authenticate",
		`Bearer error="insufficient_scope", error_description="This token lacks the ${required} scope.", scope="${required}", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
	);
	return c.json(
		{
			success: false,
			error: `This request needs the \`${required}\` scope.`,
			code: "insufficient_scope",
			required: [required],
			granted: auth.scopes,
			hint: scopeHint(required, auth.scopes),
			docs: "https://docs.devicesdk.com/errors/insufficient_scope/",
		},
		403,
	);
}

/**
 * Resolves the credential on the request into `c.var.user` + `c.var.auth`,
 * or returns the 401 response to send. Callers that need to inspect the
 * credential kind (cliAuthUser requires a session) use this directly;
 * `authenticateUser` is the middleware wrapper that then calls `next()`.
 */
export async function resolveAuthentication(
	c: AppContext,
): Promise<Response | null> {
	const token = getToken(c);

	if (!token) {
		return Response.json(
			{
				success: false,
				error:
					"Missing credentials. Provide a Bearer token, session cookie, or `dsdk_*` CLI token.",
				code: "missing_credentials",
				docs: "https://docs.devicesdk.com/errors/missing_credentials/",
			},
			{
				status: 401,
			},
		);
	}

	// Check if it's a CLI token (dsdk_ prefix)
	if (token.startsWith("dsdk_") && !token.startsWith("dsdk_refresh_")) {
		const secret = c.env.config.apiTokenSecret;
		const tokenHash = await hashToken(token, secret);

		const cliToken = await c
			.get("qb")
			.raw<{
				id: string;
				user_id: string;
				name: string;
				email: string;
				picture: string;
				verified_email: number;
				onboarding_completed: number;
				user_created_at: number;
				last_used_at: number | null;
				scope: string | null;
			}>({
				query: `SELECT ct.id, u.id as user_id, u.name, u.email, u.picture, u.verified_email, u.onboarding_completed, u.created_at as user_created_at, ct.last_used_at, ct.scope
				 FROM cli_tokens ct
				 JOIN user u ON ct.user_id = u.id
				 WHERE ct.access_token_hash = ?1 AND ct.expires_at > ?2`,
				args: [tokenHash, Date.now()],
				fetchType: FetchTypes.ONE,
			})
			.execute();

		if (!cliToken.results) {
			return Response.json(
				{
					success: false,
					error:
						"CLI token is invalid or expired. Run `devicesdk login` to issue a fresh one.",
					code: "invalid_cli_token",
					docs: "https://docs.devicesdk.com/errors/invalid_cli_token/",
				},
				{
					status: 401,
				},
			);
		}

		if (
			!setAuth(c, {
				kind: "cli",
				scopes: parseScopeList(cliToken.results.scope),
			})
		) {
			return missingScopesResponse();
		}

		// Throttle the last_used_at write to at most once per 5 minutes - an
		// unconditional UPDATE would fire on every authenticated CLI request.
		if (
			cliToken.results.last_used_at === null ||
			Date.now() - cliToken.results.last_used_at > 5 * 60 * 1000
		) {
			await c
				.get("qb")
				.raw({
					query: "UPDATE cli_tokens SET last_used_at = ?1 WHERE id = ?2",
					args: [Date.now(), cliToken.results.id],
				})
				.execute();
		}

		const cliUser: tableUser = {
			id: cliToken.results.user_id,
			name: cliToken.results.name,
			email: cliToken.results.email,
			picture: cliToken.results.picture,
			verified_email: cliToken.results.verified_email,
			// CLI tokens are issued to users who have already onboarded; default to 1
			// so the wizard never appears in CLI-authenticated contexts.
			onboarding_completed: cliToken.results.onboarding_completed ?? 1,
			created_at: cliToken.results.user_created_at,
		};
		c.set("user", cliUser);
		return null;
	}

	const sessionTokenHash = await hashToken(token, c.env.config.apiTokenSecret);
	const session = await c
		.get("qb")
		.fetchOne<tableUser>({
			tableName: "user_sessions us",
			fields: "u.*",
			join: {
				table: "user u",
				on: "us.user_id = u.id",
			},
			where: {
				conditions: ["us.token = ?1", "us.expires_at > ?2"],
				params: [sessionTokenHash, Date.now()],
			},
		})
		.execute();

	if (!session.results) {
		const secret = c.env.config.apiTokenSecret;
		const apiTokenHash = await hashToken(token, secret);

		const tokenUser = await c
			.get("qb")
			.fetchOne<
				tableUser & {
					token_scope: string | null;
					token_project_id: string | null;
					token_device_id: string | null;
					token_id: string;
				}
			>({
				tableName: "tokens t",
				fields:
					"u.*, t.id as token_id, t.scope as token_scope, t.project_id as token_project_id, t.device_id as token_device_id",
				join: {
					table: "user u",
					on: "t.user_id = u.id",
				},
				where: {
					// NULL expires_at = never expires (pre-existing + dashboard-created
					// tokens); OAuth-minted tokens (see src/oauth/) set a real expiry.
					conditions: [
						"t.token_hash = ?1",
						"(t.expires_at IS NULL OR t.expires_at > ?2)",
					],
					params: [apiTokenHash, Date.now()],
				},
			})
			.execute();

		if (!tokenUser.results) {
			return Response.json(
				{
					success: false,
					error:
						"Token is invalid or expired. For CLI tokens (dsdk_*), run `devicesdk login`. For dashboard sessions, sign in again.",
					code: "invalid_token",
					docs: "https://docs.devicesdk.com/errors/invalid_token/",
				},
				{
					status: 401,
				},
			);
		}

		const {
			token_id,
			token_scope,
			token_project_id,
			token_device_id,
			...tokenUserRow
		} = tokenUser.results;
		const tokenScopes = parseScopeList(token_scope);
		const isDeviceToken = tokenScopes.includes("device");
		// A device token without its binding cannot be used safely; treat it as
		// invalid rather than as a broader token.
		if (isDeviceToken && (!token_project_id || !token_device_id)) {
			return Response.json(
				{
					success: false,
					error: "Device token is not bound to a device.",
					code: "invalid_device_token",
					hint: "Download the device firmware again (or rotate its token) so it receives a bound credential.",
					docs: "https://docs.devicesdk.com/errors/device_token_scope/",
				},
				{ status: 401 },
			);
		}
		if (
			!setAuth(c, {
				kind: isDeviceToken ? "device" : "api",
				scopes: tokenScopes,
				tokenId: token_id,
				...(isDeviceToken
					? {
							device: {
								projectId: token_project_id as string,
								deviceId: token_device_id as string,
							},
						}
					: {}),
			})
		) {
			return missingScopesResponse();
		}

		c.set("user", tokenUserRow);
		return null;
	}

	if (!setAuth(c, { kind: "session", scopes: ["admin"] })) {
		return missingScopesResponse();
	}

	c.set("user", session.results);
	return null;
}

export async function authenticateUser(c: AppContext, next: Next) {
	const response = await resolveAuthentication(c);
	if (response) return response;
	await next();
}

export async function handleLogout(c: AppContext) {
	// Delete the session from the database. Sessions are stored hashed, so
	// hash the presented cookie token before matching.
	const token = getCookie(c, SESSION_COOKIE_NAME);
	if (token) {
		const tokenHash = await hashToken(token, c.env.config.apiTokenSecret);
		await c
			.get("qb")
			.delete({
				tableName: "user_sessions",
				where: {
					conditions: ["token = ?1"],
					params: [tokenHash],
				},
			})
			.execute();
	}

	clearSessionCookie(c);

	return c.json({
		success: true,
		message: "Logged out successfully",
	});
}
