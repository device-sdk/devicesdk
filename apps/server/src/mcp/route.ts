import { StreamableHTTPTransport } from "@hono/mcp";
import type { AppContext, Env } from "../types";
import { errorEnvelope } from "./errors";
import { buildMcpServer } from "./mcpServer";
import {
	consumeRateLimit,
	createToolRateLimiter,
	rateLimitIdentity,
} from "./rateLimit";
import { resolveSimulationPolicy } from "./simulationPolicy";
import type { LoopbackFn } from "./tools";

/**
 * Minimal shape this module needs from the top-level Hono app: just
 * `.request()`, used to re-enter the REST API in-process (see tools.ts).
 * Deliberately structural (not `import type { app } from "../index"`) - index.ts
 * mounts this route, so importing the `app` value here would be a module
 * import cycle. index.ts passes its own `app` in when it calls
 * `createMcpPostRoute(app)`; any object with a Hono-shaped `.request()` works.
 */
export interface AppRequester {
	request: (
		input: string,
		requestInit?: RequestInit,
		env?: Env,
	) => Response | Promise<Response>;
}

/**
 * Joins raw path segments into an absolute path, encoding each segment
 * individually. No user-controlled string ever reaches `new URL` unencoded:
 * "/" and "?"/"#" inside a value become %2F/%3F/%23 instead of introducing
 * extra path segments or a query string. Dot segments are the exception -
 * encodeURIComponent leaves "." and ".." untouched - so the joined path is
 * re-parsed and compared: URL normalization would collapse them into a
 * different route, and that mismatch is refused.
 */
export function joinLoopbackPath(segments: string[]): string {
	const rawPath = `/${segments.map((s) => encodeURIComponent(s)).join("/")}`;
	const url = new URL(rawPath, "http://internal.invalid");
	if (url.pathname !== rawPath) {
		throw new Error(`Unsafe loopback path: ${rawPath}`);
	}
	return rawPath;
}

function buildLoopback(appLike: AppRequester, c: AppContext): LoopbackFn {
	// Forward exactly the credential that authenticated the outer /mcp call so
	// the inner REST call authenticates as the same user: the Bearer token when
	// present, otherwise the session cookie (a browser/embedded MCP client
	// authenticated by cookie only). Never both - the cookie cannot add
	// privilege the outer request did not already have, and forwarding it
	// unnecessarily widens what an inner request carries.
	const authHeader = c.req.header("Authorization");
	const cookieHeader = authHeader ? undefined : c.req.header("Cookie");

	return async (method, segments, opts) => {
		// Belt-and-braces on top of the per-tool zod charset checks: ".."
		// survives encodeURIComponent unchanged, so re-parse the joined path
		// and verify URL normalization left it alone. A mismatch means a
		// traversal attempt slipped past validation - refuse loudly.
		const rawPath = joinLoopbackPath(segments);
		const url = new URL(rawPath, "http://internal.invalid");
		if (opts?.query) {
			for (const [key, value] of Object.entries(opts.query)) {
				if (value !== undefined) url.searchParams.set(key, String(value));
			}
		}

		const headers: Record<string, string> = {};
		if (authHeader) headers.Authorization = authHeader;
		if (cookieHeader) headers.Cookie = cookieHeader;

		let body: string | undefined;
		if (opts?.body !== undefined) {
			body = JSON.stringify(opts.body);
			headers["Content-Type"] = "application/json";
		}

		const res = await appLike.request(
			`${url.pathname}${url.search}`,
			{ method, headers, body },
			c.env,
		);
		const text = await res.text();
		let parsed: unknown;
		try {
			parsed = text ? JSON.parse(text) : undefined;
		} catch {
			parsed = undefined;
		}
		// Headers carry Retry-After (429) and other mapping hints into the MCP
		// error envelope; the tool layer never sees the raw Response.
		const responseHeaders: Record<string, string> = {};
		res.headers.forEach((value, key) => {
			responseHeaders[key.toLowerCase()] = value;
		});
		return { status: res.status, body: parsed, headers: responseHeaders };
	};
}

/**
 * Builds the `POST /mcp` handler. Stateless: a fresh McpServer + transport is
 * constructed per request (no `Mcp-Session-Id`, no server-to-client push
 * streams), so there is no cross-request state to leak between callers or
 * clean up between requests.
 */
export function createMcpPostRoute(appLike: AppRequester) {
	return async (c: AppContext) => {
		const auth = c.get("auth");
		const identity = rateLimitIdentity(auth, c.get("user").id);

		// Coarse per-credential budget for every POST /mcp (initialize,
		// tools/list, tools/call, ..). The per-tool, per-class budgets are
		// enforced inside the tool handlers, before any work happens.
		const requestBudget = consumeRateLimit(
			identity,
			"requests",
			c.env.config.mcpRateLimits,
		);
		if (!requestBudget.ok) {
			const envelope = errorEnvelope("rate_limited", {
				message: "Too many MCP requests for this token. Retry after the delay.",
				details: {
					bucket: "requests",
					retry_after_seconds: requestBudget.retryAfterSeconds,
				},
			});
			return c.json(
				{
					jsonrpc: "2.0",
					// The JSON-RPC id lives in the body we did not parse; null is
					// valid for an error that cannot be tied to a request.
					error: { code: -32000, message: envelope.message, data: envelope },
					id: null,
				},
				429,
				// 429 is not a 405: no Allow header (it names methods a resource
				// accepts; here the method is fine, the budget is not).
				{ "Retry-After": String(requestBudget.retryAfterSeconds) },
			);
		}

		const loopback = buildLoopback(appLike, c);
		const simulatePolicy = await resolveSimulationPolicy(c.env.config.simulate);
		const server = buildMcpServer({
			loopback,
			docsIndexPath: c.env.config.docsIndexPath,
			// mcpAuth resolved the credential; tools enforce scopes per call.
			scopes: auth.scopes,
			consumeRateLimit: createToolRateLimiter(
				c.env.config.mcpRateLimits,
				identity,
			),
			identity,
			simulate: simulatePolicy,
		});
		const transport = new StreamableHTTPTransport({
			// Stateless mode (MCP SDK): no session id is generated or validated.
			sessionIdGenerator: undefined,
			// Plain JSON responses - fitting for a stateless server with no
			// server-initiated push, and simpler for every client to consume.
			enableJsonResponse: true,
		});
		await server.connect(transport);
		const res = await transport.handleRequest(c);
		// The MCP SDK's own type says `Response | undefined`; every branch in
		// the POST handler we rely on (stateless, enableJsonResponse) actually
		// returns a Response, but keep a defensive fallback rather than `!`.
		return (
			res ??
			c.json(
				{ success: false, error: "MCP transport produced no response" },
				500,
			)
		);
	};
}

/** GET and DELETE are not supported by this stateless server. */
export function mcpMethodNotAllowed(c: AppContext) {
	return c.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: "Method not allowed." },
			id: null,
		},
		405,
		{ Allow: "POST" },
	);
}
