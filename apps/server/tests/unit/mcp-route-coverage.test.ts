import { describe, expect, test } from "bun:test";
import { ROUTE_SCOPES } from "../../src/foundation/routeScopes";
import {
	ROUTES_WITHOUT_TOOL,
	TOOL_EXTRA_ROUTES,
	TOOL_ROUTES,
} from "../../src/mcp/catalog";

const key = (route: { method: string; path: string }) =>
	`${route.method} ${route.path}`;

/** Every route that a person can call with a session or a token. */
const userRoutes = ROUTE_SCOPES.filter(
	(rule) => rule.policy !== "public" && rule.policy !== "device",
).map(key);

const toolRoutes = new Set(
	[...Object.values(TOOL_ROUTES), ...Object.values(TOOL_EXTRA_ROUTES).flat()]
		.filter((route) => "path" in route)
		.map(key),
);
const excluded = ROUTES_WITHOUT_TOOL.map(key);

describe("MCP covers the REST API", () => {
	test("every route has a tool or a reason not to have one", () => {
		const missing = userRoutes.filter(
			(route) => !toolRoutes.has(route) && !excluded.includes(route),
		);
		expect(missing).toEqual([]);
	});

	test("the exceptions are real routes without a tool", () => {
		for (const route of excluded) {
			expect({ route, exists: userRoutes.includes(route) }).toEqual({
				route,
				exists: true,
			});
			expect({ route, hasTool: toolRoutes.has(route) }).toEqual({
				route,
				hasTool: false,
			});
		}
	});
});
