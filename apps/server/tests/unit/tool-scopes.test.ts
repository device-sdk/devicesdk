import { describe, expect, test } from "bun:test";
import { matchRouteScope } from "../../src/foundation/routeScopes";
import { TOOL_ROUTES, TOOL_SCOPES } from "../../src/mcp/tools";

/**
 * A tool's declared scope is only meaningful if the REST route it re-enters
 * enforces the same scope. TOOL_ROUTES is the bridge; this test fails when the
 * two tables drift (or a tool is added to one and not the other).
 */
describe("mcp tool scopes match their REST routes", () => {
	test("every tool declares both a scope and a route", () => {
		expect(Object.keys(TOOL_ROUTES).sort()).toEqual(
			Object.keys(TOOL_SCOPES).sort(),
		);
	});

	test("each REST tool re-enters a route whose policy equals its scope", () => {
		for (const [name, route] of Object.entries(TOOL_ROUTES)) {
			const scope = TOOL_SCOPES[name as keyof typeof TOOL_SCOPES];
			expect(scope).toBeDefined();
			if ("local" in route) continue;
			const path = route.path.replace(/:[^/]+/g, "concrete-value");
			const rule = matchRouteScope(route.method, path);
			expect({ name, rule: rule ?? null }).toEqual({
				name,
				rule: { method: route.method, path: route.path, policy: scope },
			});
		}
	});

	test("the only local tools check read in their handlers", () => {
		const local = Object.entries(TOOL_ROUTES)
			.filter(([, route]) => "local" in route)
			.map(([name]) => name)
			.sort();
		expect(local).toEqual(["devicesdk_docs_read", "devicesdk_docs_search"]);
		for (const name of local) {
			expect(TOOL_SCOPES[name as keyof typeof TOOL_SCOPES]).toBe("read");
		}
	});
});
