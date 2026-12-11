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

	// --- Projects -----------------------------------------------------------
	{ method: "GET", path: "/v1/projects", policy: "read" },
	{ method: "POST", path: "/v1/projects", policy: "write" },
	{ method: "GET", path: "/v1/projects/:projectId", policy: "read" },
	{ method: "PUT", path: "/v1/projects/:projectId", policy: "write" },
	{ method: "DELETE", path: "/v1/projects/:projectId", policy: "admin" },
	{ method: "GET", path: "/v1/projects/:projectId/metrics", policy: "read" },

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
	// Talks to the physical device (GPIO, I2C, reboot, ...).
	{
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/command",
		policy: "hardware",
	},
	// The firmware connects with its own device token (scope `hardware`).
	{
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/connect/websocket",
		policy: "hardware",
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
