import { describe, expect, test } from "bun:test";
import {
	matchRouteScope,
	ROUTE_SCOPES,
	type RouteScopeRule,
} from "../../src/foundation/routeScopes";
import {
	TOOL_EXTRA_ROUTES,
	TOOL_ROUTES,
	TOOL_SCOPES,
	type ToolExtraRoute,
} from "../../src/mcp/catalog";

const toolNames = Object.keys(TOOL_SCOPES).sort();
const scopes = TOOL_SCOPES as Record<string, string>;

/** Every extra route a tool may call, flattened. */
function extras(name: string): ToolExtraRoute[] {
	return (
		(TOOL_EXTRA_ROUTES as Record<string, readonly ToolExtraRoute[]>)[name] ?? []
	);
}

/**
 * A tool's declared scope is only meaningful if the REST route it re-enters
 * enforces the same scope. TOOL_ROUTES is the bridge; this test fails when the
 * two tables drift (or a tool is added to one and not the other), and it also
 * checks every argument-dependent branch listed in TOOL_EXTRA_ROUTES (delete
 * actions are admin even though the tool's own scope is write).
 */
describe("mcp tool scopes match their REST routes", () => {
	test("every tool declares both a scope and a primary route", () => {
		expect(Object.keys(TOOL_ROUTES).sort()).toEqual(toolNames);
	});

	test("each primary route exists in ROUTE_SCOPES with exactly its scope", () => {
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

	test("every extra route exists in ROUTE_SCOPES with its declared policy", () => {
		for (const name of toolNames) {
			for (const extra of extras(name)) {
				const matches = ROUTE_SCOPES.filter(
					(rule) => rule.method === extra.method && rule.path === extra.path,
				);
				expect({ name, extra: extra.path, routes: matches.length }).toEqual({
					name,
					extra: extra.path,
					routes: 1,
				});
				expect({ name, extra: extra.path, policy: matches[0]?.policy }).toEqual(
					{
						name,
						extra: extra.path,
						policy: extra.policy,
					},
				);
			}
		}
	});

	test("extras never belong to a tool that does not exist", () => {
		for (const name of Object.keys(TOOL_EXTRA_ROUTES)) {
			expect({ name, known: toolNames.includes(name) }).toEqual({
				name,
				known: true,
			});
		}
	});

	test("the compiled matcher resolves each declared route to its policy", () => {
		for (const [name, route] of Object.entries(TOOL_ROUTES)) {
			if ("local" in route) continue;
			const path = route.path.replace(/:[^/]+/g, "concrete-value");
			const rule = matchRouteScope(route.method, path);
			expect({ name, rule }).toEqual({
				name,
				rule: { method: route.method, path: route.path, policy: scopes[name] },
			});
		}
		for (const name of toolNames) {
			for (const extra of extras(name)) {
				const path = extra.path.replace(/:[^/]+/g, "concrete-value");
				const rule = matchRouteScope(extra.method, path);
				expect({ name, extra: extra.path, rule }).toEqual({
					name,
					extra: extra.path,
					rule: {
						method: extra.method,
						path: extra.path,
						policy: extra.policy,
					},
				});
			}
		}
	});

	test("local tools never re-enter REST and declare their own scope", () => {
		const local = Object.entries(TOOL_ROUTES)
			.filter(([, route]) => "local" in route)
			.map(([name]) => name)
			.sort();
		// Docs tools read the local FTS index; simulate runs the isolated
		// child-process harness. Simulate executes user code, so it is write.
		expect(local).toEqual([
			"devicesdk_docs_read",
			"devicesdk_docs_search",
			"devicesdk_simulate",
		]);
		expect(scopes.devicesdk_docs_read).toBe("read");
		expect(scopes.devicesdk_docs_search).toBe("read");
		expect(scopes.devicesdk_simulate).toBe("write");
	});

	test("delete branches are admin in both tables and in the tool scope", () => {
		// The tool's own scope stays write (update is the default action); the
		// delete branch is admin. If either side changes, this fails loudly.
		expect(TOOL_SCOPES.devicesdk_update_project).toBe("write");
		expect(TOOL_SCOPES.devicesdk_update_device).toBe("write");
		const projectDelete = extras("devicesdk_update_project")[0];
		const deviceDelete = extras("devicesdk_update_device")[0];
		expect(projectDelete?.method).toBe("DELETE");
		expect(deviceDelete?.method).toBe("DELETE");
		expect(projectDelete?.policy).toBe("admin");
		expect(deviceDelete?.policy).toBe("admin");
		expect(TOOL_SCOPES.devicesdk_device_token_rotate).toBe("admin");
	});
});
