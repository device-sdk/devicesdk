import type { Scope } from "./scopes";

/**
 * Single route -> scope table for the authenticated REST API (plans/016 F1.1).
 *
 * This is the only place that decides which scope a request needs. The
 * `authorizeRequestScope` middleware in `foundation/auth.ts` consults it, and
 * `tests/unit/route-scopes.test.ts` fails when a registered `/v1` route has no
 * entry here (or when an entry no longer matches a registered route), so a new
 * endpoint cannot silently ship without a declared scope.
 *
 * Rules:
 * - GET/HEAD need `read`.
 * - Mutations (create/update project, device, env, script upload/deploy) need
 *   `write`.
 * - Anything that talks to the physical device (send_command, WS connect) or
 *   patches credentials into a firmware image needs `hardware`.
 * - Deleting a project/device/account, managing tokens, changing the password
 *   needs `admin`.
 * - `public` marks the handful of pre-auth routes so the table stays a
 *   complete inventory rather than a partial one.
 *
 * In a project that is shared with the caller, the same table decides what the
 * role allows (`resolveProject`): `view` the `read` routes, `edit` also `write`
 * and `hardware`, the owner all of them.
 */
export type RoutePolicy = Scope | "public";

export interface RouteScopeRule {
	method: string;
	path: string;
	policy: RoutePolicy;
}

export const ROUTE_SCOPES: readonly RouteScopeRule[] = [
	// --- Unauthenticated (registered before the auth middleware) -----------
	{ method: "GET", path: "/v1/auth/status", policy: "public" },
	{ method: "POST", path: "/v1/auth/register", policy: "public" },
	{ method: "POST", path: "/v1/auth/login", policy: "public" },
	{ method: "POST", path: "/v1/cli/auth/start", policy: "public" },
	{ method: "POST", path: "/v1/cli/auth/poll", policy: "public" },
	{ method: "POST", path: "/v1/cli/auth/refresh", policy: "public" },
	// Authenticated by the webhook signature inside the handler.
	{ method: "POST", path: "/v1/hooks/:webhookId", policy: "public" },

	// --- Account ------------------------------------------------------------
	{ method: "POST", path: "/v1/auth/logout", policy: "read" },
	{ method: "POST", path: "/v1/auth/change-password", policy: "admin" },
	{ method: "GET", path: "/v1/user/me", policy: "read" },
	{ method: "DELETE", path: "/v1/user/me", policy: "admin" },
	{ method: "PATCH", path: "/v1/user/me/onboarding", policy: "write" },
	{ method: "POST", path: "/v1/cli/auth/revoke", policy: "admin" },

	// --- Token management (dashboard-owned secrets) -------------------------
	{ method: "GET", path: "/v1/tokens", policy: "admin" },
	{ method: "POST", path: "/v1/tokens", policy: "admin" },
	{ method: "DELETE", path: "/v1/tokens/:tokenId", policy: "admin" },
	{ method: "GET", path: "/v1/tokens/cli", policy: "admin" },
	{ method: "DELETE", path: "/v1/tokens/cli/:tokenId", policy: "admin" },

	// --- Server administration ----------------------------------------------
	// A backup contains every account's data, password/token hashes and the
	// HMAC secret: admin only, and only the owner of the server
	// (`requireServerOwner`). Restore is offline-only and has no route.
	{ method: "POST", path: "/v1/admin/backup", policy: "admin" },
	{ method: "POST", path: "/v1/admin/backup/daily", policy: "admin" },
	{ method: "POST", path: "/v1/admin/alerts/test", policy: "admin" },
	{ method: "GET", path: "/v1/admin/ota/keys", policy: "admin" },
	// The standby keys: only the owner of the server, like the backups.
	{
		method: "POST",
		path: "/v1/admin/ota/keys/standby/export",
		policy: "admin",
	},
	{
		method: "POST",
		path: "/v1/admin/ota/keys/standby/confirm",
		policy: "admin",
	},
	{ method: "POST", path: "/v1/admin/ota/sign", policy: "admin" },
	{ method: "GET", path: "/v1/admin/ota/releases", policy: "admin" },
	{ method: "GET", path: "/v1/admin/ota/trust", policy: "admin" },
	{ method: "GET", path: "/v1/admin/tls", policy: "admin" },
	{ method: "POST", path: "/v1/admin/tls/standby/export", policy: "admin" },
	{ method: "POST", path: "/v1/admin/tls/standby/confirm", policy: "admin" },
	{ method: "GET", path: "/v1/admin/backups", policy: "admin" },
	{ method: "GET", path: "/v1/admin/backups/:id", policy: "admin" },

	// --- Gallery ------------------------------------------------------------
	{ method: "GET", path: "/v1/examples", policy: "read" },
	{ method: "GET", path: "/v1/examples/:exampleId", policy: "read" },

	// --- Projects -----------------------------------------------------------
	{ method: "GET", path: "/v1/projects", policy: "read" },
	{ method: "POST", path: "/v1/projects", policy: "write" },
	{ method: "GET", path: "/v1/projects/:projectId", policy: "read" },
	{ method: "PUT", path: "/v1/projects/:projectId", policy: "write" },
	{ method: "DELETE", path: "/v1/projects/:projectId", policy: "admin" },
	{ method: "GET", path: "/v1/projects/:projectId/metrics", policy: "read" },
	{ method: "GET", path: "/v1/projects/:projectId/members", policy: "read" },
	// Gives another account access. A member may also delete their own row.
	{ method: "PUT", path: "/v1/projects/:projectId/members", policy: "admin" },
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/members/:userId",
		policy: "admin",
	},

	// --- Env vars -----------------------------------------------------------
	{ method: "GET", path: "/v1/projects/:projectId/env", policy: "read" },
	{ method: "PUT", path: "/v1/projects/:projectId/env", policy: "write" },
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/env/:key",
		policy: "write",
	},

	// --- Devices ------------------------------------------------------------
	{ method: "GET", path: "/v1/projects/:projectId/devices", policy: "read" },
	{ method: "POST", path: "/v1/projects/:projectId/devices", policy: "write" },
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId",
		policy: "read",
	},
	{
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId",
		policy: "write",
	},
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/devices/:deviceId",
		policy: "admin",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/status",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/metrics",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/entities",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/state",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/state/:entity",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/kv",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/kv/:key",
		policy: "read",
	},
	{
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId/kv/:key",
		policy: "write",
	},
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/devices/:deviceId/kv/:key",
		policy: "write",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/methods",
		policy: "read",
	},
	{
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId/entities",
		policy: "write",
	},
	// Patches a fresh credential into the image and rotates the device token.
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/firmware",
		policy: "hardware",
	},
	// Rotate / revoke the device credential without reflashing. Admin only;
	// both cut the live device WebSocket.
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/token",
		policy: "admin",
	},
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/devices/:deviceId/token",
		policy: "admin",
	},
	// Talks to the physical device (GPIO, I2C, reboot, ...).
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/command",
		policy: "hardware",
	},
	// Runs a method of the deployed script. `write` like a deploy: that scope
	// can already replace the script, so it does not grant anything new.
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/call/:method",
		policy: "write",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/alerts",
		policy: "read",
	},
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/alerts",
		policy: "write",
	},
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/devices/:deviceId/alerts/:ruleId",
		policy: "write",
	},
	// A webhook is a standing credential to call one method: admin to mint or
	// remove, like tokens. Listing never returns secrets.
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/webhooks",
		policy: "read",
	},
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/webhooks",
		policy: "admin",
	},
	{
		method: "DELETE",
		path: "/v1/projects/:projectId/devices/:deviceId/webhooks/:webhookId",
		policy: "admin",
	},
	// Lets whoever has it change the device's Wi-Fi, so `read` is not enough.
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/wifi-setup",
		policy: "hardware",
	},
	// Firmware state of every device, and signed OTA offers to all of them.
	{ method: "GET", path: "/v1/projects/:projectId/ota", policy: "read" },
	{ method: "GET", path: "/v1/projects/:projectId/panel", policy: "read" },
	{ method: "PUT", path: "/v1/projects/:projectId/panel", policy: "write" },
	{ method: "POST", path: "/v1/projects/:projectId/ota", policy: "hardware" },
	// Sends a signed OTA offer (confirm:true); explicit build selection
	// additionally requires admin inside the handler.
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/ota",
		policy: "hardware",
	},
	// Signed OTA image download: the device token is bound to this device.
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/ota",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/ota/:build",
		policy: "device",
	},
	// Device firmware credentials are bound to exactly this device: the route
	// only admits a `device` token whose (project, device) matches.
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/connect/websocket",
		policy: "device",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/watch",
		policy: "read",
	},

	// --- Scripts ------------------------------------------------------------
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script",
		policy: "read",
	},
	// Only parses the text in the body.
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/script/check",
		policy: "read",
	},
	{
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId/script",
		policy: "write",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions",
		policy: "read",
	},
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions/:versionId",
		policy: "read",
	},
	// Deploying restarts the device, but it is the normal agent write flow, so
	// it needs `write` (not `hardware`).
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions/:versionId/deploy",
		policy: "write",
	},
	{
		method: "PUT",
		path: "/v1/projects/:projectId/scripts",
		policy: "write",
	},

	// --- Logs ---------------------------------------------------------------
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/logs",
		policy: "read",
	},
];

/**
 * Policy for every route outside /v1. Those routes do not go through the
 * route-scope middleware, so their access rule is decided explicitly here:
 *
 * - `public`: no credentials (health, discovery, API schema, SPA shell).
 * - `session`: only a dashboard session (`auth.kind === "session"`); used by
 *   /cli/auth and /oauth/authorize because both mint broader credentials.
 * - `any-token`: any valid credential; the route itself is not scope-gated,
 *   either because it is just a 405 (GET/DELETE /mcp) or because the per-call
 *   scope is enforced inside (POST /mcp tools re-enter /v1 routes).
 * - `dedicated-token`: the route performs its own dedicated bearer-token auth
 *   (the Prometheus /metrics endpoint) and never uses user/API credentials.
 *
 * `tests/unit/route-scopes.test.ts` asserts this table matches the routes the
 * app actually registers, so a new non-/v1 surface cannot skip the decision.
 */
export type NonV1Policy =
	| "public"
	| "session"
	| "any-token"
	| "dedicated-token";

export interface NonV1RoutePolicy {
	method: string;
	path: string;
	policy: NonV1Policy;
}

export const NON_V1_ROUTE_POLICIES: readonly NonV1RoutePolicy[] = [
	// API schema/docs: static, no tenant data.
	{ method: "GET", path: "/api-docs", policy: "public" },
	{ method: "GET", path: "/redocs", policy: "public" },
	{ method: "GET", path: "/openapi.json", policy: "public" },
	{ method: "GET", path: "/openapi.yaml", policy: "public" },

	// Credential-minting pages: a dashboard session is mandatory.
	{ method: "GET", path: "/cli/auth", policy: "session" },
	{ method: "POST", path: "/cli/auth", policy: "session" },
	{ method: "GET", path: "/oauth/authorize", policy: "session" },
	{ method: "POST", path: "/oauth/authorize", policy: "session" },

	// MCP: any valid token may connect; each tool re-enters /v1, whose route
	// scope (or the docs_search local check) decides per call.
	{ method: "POST", path: "/mcp", policy: "any-token" },
	{ method: "GET", path: "/mcp", policy: "public" }, // 405, no auth needed
	{ method: "DELETE", path: "/mcp", policy: "public" }, // 405

	// OAuth discovery + protocol endpoints (spec-mandated unauthenticated,
	// rate-limited where they allocate state).
	{
		method: "GET",
		path: "/.well-known/oauth-protected-resource",
		policy: "public",
	},
	{
		method: "GET",
		path: "/.well-known/oauth-protected-resource/mcp",
		policy: "public",
	},
	{
		method: "GET",
		path: "/.well-known/oauth-authorization-server",
		policy: "public",
	},
	{ method: "POST", path: "/oauth/register", policy: "public" },
	{ method: "POST", path: "/oauth/token", policy: "public" },

	// Prometheus scrape: dedicated bearer token handled inside the route
	// (404 when METRICS_TOKEN is unset). Never public.
	{ method: "GET", path: "/metrics", policy: "dedicated-token" },

	// Probes and the dashboard SPA shell (API data behind it stays authed).
	{ method: "GET", path: "/health", policy: "public" },
	{ method: "GET", path: "/ready", policy: "public" },
	{ method: "GET", path: "/*", policy: "public" },
];

interface CompiledRule {
	rule: RouteScopeRule;
	regex: RegExp;
	/** More literal segments = more specific; used to pick the best match. */
	literals: number;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileRule(rule: RouteScopeRule): CompiledRule {
	const segments = rule.path.split("/").filter(Boolean);
	let literals = 0;
	const body = segments
		.map((segment) => {
			if (segment.startsWith(":")) return "([^/]+)";
			if (segment === "*") return "(.*)";
			literals += 1;
			return escapeRegExp(segment);
		})
		.join("/");
	return {
		rule,
		regex: new RegExp(`^/${body}/?$`),
		literals,
	};
}

/** Most specific first, so a static route always beats a param route. */
const COMPILED_RULES: CompiledRule[] = ROUTE_SCOPES.map(compileRule).sort(
	(a, b) => b.literals - a.literals || b.rule.path.length - a.rule.path.length,
);

/**
 * Resolves the scope rule for a request. HEAD falls back to the GET rule, the
 * same way Hono dispatches HEAD requests. Returns null for an undeclared
 * route; the middleware fails closed in that case.
 */
export function matchRouteScope(
	method: string,
	pathname: string,
): RouteScopeRule | null {
	const normalized =
		method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
	for (const compiled of COMPILED_RULES) {
		if (compiled.rule.method !== normalized) continue;
		if (compiled.regex.test(pathname)) return compiled.rule;
	}
	return null;
}
