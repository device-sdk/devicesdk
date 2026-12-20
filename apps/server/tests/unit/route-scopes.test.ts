import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { authorizeRequestScope } from "../../src/foundation/auth";
import {
	matchRouteScope,
	NON_V1_ROUTE_POLICIES,
	ROUTE_SCOPES,
} from "../../src/foundation/routeScopes";
import { TOKEN_SCOPES } from "../../src/foundation/scopes";
import { app } from "../../src/index";
import type { Env, Variables } from "../../src/types";

/** Replaces `:param` segments with a concrete value (the router matches any). */
function concretePath(path: string): string {
	return path.replace(/:[^/]+/g, "concrete-value");
}

const registeredV1 = [
	...new Set(
		app.routes
			.filter((route) => route.path.startsWith("/v1/"))
			.filter((route) => route.method !== "ALL")
			.map((route) => `${route.method} ${route.path}`),
	),
];
const declaredV1 = new Set(
	ROUTE_SCOPES.map((rule) => `${rule.method} ${rule.path}`),
);

const registeredNonV1 = [
	...new Set(
		app.routes
			.filter((route) => !route.path.startsWith("/v1/"))
			.filter((route) => route.method !== "ALL")
			.map((route) => `${route.method} ${route.path}`),
	),
];
const declaredNonV1 = new Set(
	NON_V1_ROUTE_POLICIES.map((rule) => `${rule.method} ${rule.path}`),
);

/**
 * The route tables must stay complete: a new endpoint (inside or outside /v1)
 * with no declared policy fails closed at runtime, and this test turns that
 * into a build failure instead.
 */
describe("route scopes: coverage", () => {
	test("every registered /v1 route has exactly one declared scope", () => {
		const missing = registeredV1.filter((key) => !declaredV1.has(key));
		expect(missing).toEqual([]);
	});

	test("every declared /v1 rule still matches a registered route", () => {
		const stale = [...declaredV1].filter((key) => !registeredV1.includes(key));
		expect(stale).toEqual([]);
	});

	test("no duplicate method+path /v1 rules", () => {
		expect(ROUTE_SCOPES.length).toBe(declaredV1.size);
	});

	test("every registered /v1 route resolves to its own rule (no shadowing)", () => {
		for (const route of app.routes) {
			if (!route.path.startsWith("/v1/")) continue;
			if (route.method === "ALL") continue;
			const declared = ROUTE_SCOPES.find(
				(rule) => rule.method === route.method && rule.path === route.path,
			);
			expect(declared).toBeDefined();
			// Identity, not a copy: a broader/sibling rule must not capture it.
			expect(matchRouteScope(route.method, concretePath(route.path))).toBe(
				declared,
			);
		}
	});

	test("every registered non-/v1 route has an explicit policy", () => {
		const missing = registeredNonV1.filter((key) => !declaredNonV1.has(key));
		expect(missing).toEqual([]);
	});

	test("every declared non-/v1 policy still matches a registered route", () => {
		const stale = [...declaredNonV1].filter(
			(key) => !registeredNonV1.includes(key),
		);
		expect(stale).toEqual([]);
	});

	test("every /v1 policy is a known scope or public", () => {
		const allowed = new Set<string>([...TOKEN_SCOPES, "public"]);
		for (const rule of ROUTE_SCOPES) {
			expect(allowed.has(rule.policy)).toBe(true);
		}
	});

	test("non-/v1 policies are declared explicitly", () => {
		const allowed = new Set([
			"public",
			"session",
			"any-token",
			"dedicated-token",
		]);
		for (const rule of NON_V1_ROUTE_POLICIES) {
			expect(allowed.has(rule.policy)).toBe(true);
		}
	});
});

describe("route scopes: resolution", () => {
	test("read routes need read", () => {
		expect(matchRouteScope("GET", "/v1/projects")?.policy).toBe("read");
		expect(
			matchRouteScope("GET", "/v1/projects/p/devices/d/logs")?.policy,
		).toBe("read");
	});

	test("mutations need write", () => {
		expect(matchRouteScope("POST", "/v1/projects")?.policy).toBe("write");
		expect(matchRouteScope("PUT", "/v1/projects/p/env")?.policy).toBe("write");
		expect(
			matchRouteScope(
				"POST",
				"/v1/projects/p/devices/d/script/versions/v/deploy",
			)?.policy,
		).toBe("write");
	});

	test("physical device access needs hardware; the device socket needs device", () => {
		expect(
			matchRouteScope("POST", "/v1/projects/p/devices/d/command")?.policy,
		).toBe("hardware");
		expect(
			matchRouteScope("POST", "/v1/projects/p/devices/d/firmware")?.policy,
		).toBe("hardware");
		expect(
			matchRouteScope("GET", "/v1/projects/p/devices/d/connect/websocket")
				?.policy,
		).toBe("device");
	});

	test("device token rotation/revocation needs admin", () => {
		expect(
			matchRouteScope("POST", "/v1/projects/p/devices/d/token")?.policy,
		).toBe("admin");
		expect(
			matchRouteScope("DELETE", "/v1/projects/p/devices/d/token")?.policy,
		).toBe("admin");
	});

	test("deletes, token management and password changes need admin", () => {
		expect(matchRouteScope("DELETE", "/v1/projects/p")?.policy).toBe("admin");
		expect(matchRouteScope("DELETE", "/v1/projects/p/devices/d")?.policy).toBe(
			"admin",
		);
		expect(matchRouteScope("GET", "/v1/tokens")?.policy).toBe("admin");
		expect(matchRouteScope("DELETE", "/v1/tokens/abc")?.policy).toBe("admin");
		expect(matchRouteScope("GET", "/v1/tokens/cli")?.policy).toBe("admin");
		expect(matchRouteScope("DELETE", "/v1/tokens/cli/abc")?.policy).toBe(
			"admin",
		);
		expect(matchRouteScope("POST", "/v1/auth/change-password")?.policy).toBe(
			"admin",
		);
	});

	test("HEAD is checked against the GET rule", () => {
		expect(matchRouteScope("HEAD", "/v1/projects")?.policy).toBe("read");
	});

	test("OPTIONS has no rule and fails closed (CORS preflight is handled earlier)", () => {
		expect(matchRouteScope("OPTIONS", "/v1/projects")).toBeNull();
	});

	test("public pre-auth routes are declared public", () => {
		expect(matchRouteScope("POST", "/v1/auth/login")?.policy).toBe("public");
		expect(matchRouteScope("GET", "/v1/auth/status")?.policy).toBe("public");
	});

	test("unknown or non-matching routes resolve to null (fail closed)", () => {
		expect(matchRouteScope("GET", "/v1/nope")).toBeNull();
		expect(matchRouteScope("PATCH", "/v1/projects")).toBeNull();
		expect(matchRouteScope("GET", "/health")).toBeNull();
	});

	test("param routes match concrete values, including a trailing slash", () => {
		expect(matchRouteScope("DELETE", "/v1/projects/my-project/")?.policy).toBe(
			"admin",
		);
	});
});

/**
 * Exercises the middleware itself: a declared route resolves to its rule, a
 * route missing from the table is refused (not silently allowed), and a scope
 * mismatch returns the actionable 403.
 */
describe("route scopes: middleware", () => {
	function scratchApp(auth: Variables["auth"]) {
		const scratch = new Hono<{ Bindings: Env; Variables: Variables }>();
		scratch.use("/v1/*", async (c, next) => {
			c.set("auth", auth);
			await next();
		});
		scratch.use("/v1/*", authorizeRequestScope);
		scratch.get("/v1/projects", (c) => c.json({ success: true }));
		scratch.get("/v1/tokens", (c) => c.json({ success: true }));
		scratch.get(
			"/v1/projects/:projectId/devices/:deviceId/connect/websocket",
			(c) => c.json({ success: true }),
		);
		scratch.post("/v1/projects/:projectId/devices/:deviceId/firmware", (c) =>
			c.json({ success: true }),
		);
		scratch.get("/v1/undeclared-route", (c) => c.json({ success: true }));
		return scratch;
	}

	test("allows a declared route when the scope is present", async () => {
		const res = await scratchApp({
			kind: "api",
			scopes: ["read"],
		}).request("/v1/projects");
		expect(res.status).toBe(200);
	});

	test("refuses a declared route without the scope (403 + headers)", async () => {
		const res = await scratchApp({
			kind: "api",
			scopes: ["write"],
		}).request("/v1/projects");
		expect(res.status).toBe(403);
		const body = (await res.json()) as {
			code: string;
			required: string[];
		};
		expect(body.code).toBe("insufficient_scope");
		expect(body.required).toEqual(["read"]);
		expect(res.headers.get("www-authenticate")).toContain(
			'error="insufficient_scope"',
		);
	});

	test("refuses admin routes for non-admin tokens", async () => {
		const res = await scratchApp({
			kind: "api",
			scopes: ["read", "write"],
		}).request("/v1/tokens");
		expect(res.status).toBe(403);
	});

	test("fails closed for a route missing from the table", async () => {
		const res = await scratchApp({
			kind: "session",
			scopes: ["admin"],
		}).request("/v1/undeclared-route");
		expect(res.status).toBe(403);
		const body = (await res.json()) as { code: string };
		expect(body.code).toBe("route_scope_undeclared");
	});

	test("a device token can only reach device WebSocket routes", async () => {
		const auth: Variables["auth"] = {
			kind: "device",
			scopes: ["device"],
			device: { projectId: "proj-uuid", deviceId: "dev-uuid" },
		};
		// Binding to the exact device is enforced by the connect handler (it
		// has the resolved UUIDs); here only the route class is checked.
		const own = await scratchApp(auth).request(
			"/v1/projects/proj-uuid/devices/dev-uuid/connect/websocket",
		);
		expect(own.status).toBe(200);

		const readRoute = await scratchApp(auth).request("/v1/projects");
		expect(readRoute.status).toBe(403);
		expect(((await readRoute.json()) as { code: string }).code).toBe(
			"device_token_scope",
		);

		// Never allowed to download firmware or mint credentials, even for
		// its own device (policy is hardware/admin, not device).
		const firmware = await scratchApp(auth).request(
			"/v1/projects/proj-uuid/devices/dev-uuid/firmware",
			{ method: "POST" },
		);
		expect(firmware.status).toBe(403);
		expect(((await firmware.json()) as { code: string }).code).toBe(
			"device_token_scope",
		);
	});

	test("admin sessions may still open the device socket (admin implies device)", async () => {
		const res = await scratchApp({
			kind: "session",
			scopes: ["admin"],
		}).request("/v1/projects/p/devices/d/connect/websocket");
		expect(res.status).toBe(200);
	});
});
