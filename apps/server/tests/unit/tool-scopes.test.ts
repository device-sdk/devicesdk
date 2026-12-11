import { describe, expect, test } from "bun:test";
import {
	matchRouteScope,
	ROUTE_SCOPES,
	type RouteScopeRule,
} from "../../src/foundation/routeScopes";
import { TOOL_ROUTES, TOOL_SCOPES } from "../../src/mcp/catalog";

const toolNames = Object.keys(TOOL_SCOPES).sort();
const scopes = TOOL_SCOPES as Record<string, string>;

/**
 * A tool's declared scope is only meaningful if the REST route it re-enters
 * enforces the same scope. TOOL_ROUTES is the bridge; this test fails when the
 * two tables drift (or a tool is added to one and not the other).
 *
 * The parity check is done against the raw ROUTE_SCOPES table, not just the
 * compiled matcher: a rule with the right method/shape but a different policy
 * must fail, and a route that exists in ROUTE_SCOPES with two entries must not
 * let one shadow the other.
 */
describe("mcp tool scopes match their REST routes", () => {
	test("every tool declares both a scope and a route", () => {
		expect(Object.keys(TOOL_ROUTES).sort()).toEqual(toolNames);
	});

	test("each tool's route exists in ROUTE_SCOPES with exactly its scope", () => {
		for (const [name, route] of Object.entries(TOOL_ROUTES)) {
			if ("local" in route) continue;
			const matches: RouteScopeRule[] = ROUTE_SCOPES.filter(
				(rule) => rule.method === route.method && rule.path === route.path,
			);
			expect({ name, routes: matches.length }).toEqual({ name, routes: 1 });
			expect({ name, policy: matches[0]?.policy }).toEqual({
				name,
				policy: scopes[name],
			});
		}
	});

	test("the compiled matcher resolves each tool route to the same scope", () => {
		for (const [name, route] of Object.entries(TOOL_ROUTES)) {
			if ("local" in route) continue;
			const path = route.path.replace(/:[^/]+/g, "concrete-value");
			const rule = matchRouteScope(route.method, path);
			expect({ name, rule }).toEqual({
				name,
				rule: { method: route.method, path: route.path, policy: scopes[name] },
			});
		}
	});

	test("only the docs tools are local, and both require read", () => {
		const local = Object.entries(TOOL_ROUTES)
			.filter(([, route]) => "local" in route)
			.map(([name]) => name)
			.sort();
		expect(local).toEqual(["devicesdk_docs_read", "devicesdk_docs_search"]);
		for (const name of local) {
			expect(scopes[name]).toBe("read");
		}
	});
});
