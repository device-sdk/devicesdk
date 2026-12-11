import { describe, expect, test } from "bun:test";
import {
	matchRouteScope,
	ROUTE_SCOPES,
} from "../../src/foundation/routeScopes";
import { TOKEN_SCOPES } from "../../src/foundation/scopes";
import { app } from "../../src/index";

/**
 * The route table must stay complete: a new `/v1` endpoint with no declared
 * scope would fail closed at runtime (403 route_scope_undeclared), and this
 * test turns that into a build failure instead.
 */
describe("route scopes: coverage", () => {
	const registered = new Set(
		app.routes
			.filter((route) => route.path.startsWith("/v1/"))
			.filter((route) => route.method !== "ALL")
			.map((route) => `${route.method} ${route.path}`),
	);
	const declared = new Set(
		ROUTE_SCOPES.map((rule) => `${rule.method} ${rule.path}`),
	);

	test("every registered /v1 route has exactly one declared scope", () => {
		const missing = [...registered].filter((key) => !declared.has(key));
		expect(missing).toEqual([]);
	});

	test("every declared rule still matches a registered route", () => {
		const stale = [...declared].filter((key) => !registered.has(key));
		expect(stale).toEqual([]);
	});

	test("no duplicate method+path rules", () => {
		expect(ROUTE_SCOPES.length).toBe(declared.size);
	});

	test("every policy is a known scope or public", () => {
		const allowed = new Set<string>([...TOKEN_SCOPES, "public"]);
		for (const rule of ROUTE_SCOPES) {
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

	test("physical device access needs hardware", () => {
		expect(
			matchRouteScope("POST", "/v1/projects/p/devices/d/command")?.policy,
		).toBe("hardware");
		expect(
			matchRouteScope("POST", "/v1/projects/p/devices/d/firmware")?.policy,
		).toBe("hardware");
		expect(
			matchRouteScope("GET", "/v1/projects/p/devices/d/connect/websocket")
				?.policy,
		).toBe("hardware");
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
