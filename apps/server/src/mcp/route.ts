import { isIP } from "node:net";
import {
	createMcpHandler,
	isLegacyRequest,
	validateHostHeader,
	validateOriginHeader,
} from "@modelcontextprotocol/server";
import { logger as serverLogger } from "../foundation/logger";
import type { AppContext, Env } from "../types";
import { errorEnvelope } from "./errors";
import { buildMcpServer } from "./mcpServer";
import { PlanTokenStore } from "./planTokens";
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
 * Request-body cap for POST /mcp. The v2 handler defaults to 4 MiB
 * (4,194,304 bytes), but devicesdk_deploy_batch accepts up to 4 MiB of raw
 * script bytes before JSON encoding and sibling fields, so a legitimately
 * over-budget batch can exceed 4 MiB. A 16 MiB bound keeps the tool-level
 * `invalid_request` validation authoritative while still bounding both
 * Content-Length-declared and chunked/streamed bodies; a declared larger
 * Content-Length is rejected with 413 before isLegacyRequest reads the body.
 */
export const MCP_MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;

/**
 * Cap for buffering a v2 legacy SSE response before returning its equivalent
 * JSON body. Tool results are already capped well below this; an oversized
 * synthetic stream is cancelled instead of buffered without bound.
 */
export const MCP_MAX_LEGACY_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Warn once per configured server and hostname when Bearer bypasses the allowlist. */
const warnedHostsByConfig = new WeakMap<object, Set<string>>();

function warnHostOutsideAllowlist(c: AppContext, hostname: string): void {
	let warned = warnedHostsByConfig.get(c.env.config);
	if (!warned) {
		warned = new Set<string>();
		warnedHostsByConfig.set(c.env.config, warned);
	}
	if (warned.has(hostname)) return;
	warned.add(hostname);
	serverLogger.warn(
		`MCP Bearer request accepted for Host outside allowlist: ${hostname}`,
		{ host: hostname },
	);
}

function parseHostHeader(
	hostHeader: string,
): { hostname: string; host: string } | null {
	const trimmed = hostHeader.trim();
	if (!trimmed || /[\s/@?#]/.test(trimmed)) return null;
	try {
		const url = new URL(`http://${trimmed}`);
		if (url.host.toLowerCase() !== trimmed.toLowerCase()) return null;
		if (!url.hostname) return null;
		return {
			hostname: url.hostname.toLowerCase(),
			host: url.host.toLowerCase(),
		};
	} catch {
		return null;
	}
}

function isLiteralIpHostname(hostname: string): boolean {
	const raw =
		hostname.startsWith("[") && hostname.endsWith("]")
			? hostname.slice(1, -1)
			: hostname;
	return isIP(raw) !== 0;
}

function isBearerAuthorized(request: Request): boolean {
	return /^Bearer\s+\S+$/i.test(request.headers.get("authorization") ?? "");
}

function originMatchesHost(
	originHeader: string,
	hostInfo: { host: string } | null,
): boolean {
	if (!hostInfo) return false;
	try {
		const url = new URL(originHeader);
		if (url.protocol !== "http:" && url.protocol !== "https:") return false;
		return url.host.toLowerCase() === hostInfo.host;
	} catch {
		return false;
	}
}

function mcpForbidden(c: AppContext, message: string): Response {
	return c.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message },
			id: null,
		},
		403,
	);
}

/**
 * DNS-rebinding / cross-origin guard for `/mcp` (plans/024): the v2 handler
 * itself validates neither `Host` nor `Origin`, so both are checked here.
 *
 * Host policy:
 * - allowlisted hosts (startup snapshot + PUBLIC_URL + MCP_ALLOWED_HOSTS) and
 *   literal IP Hosts are always accepted (DNS rebinding requires a DNS name);
 * - a request authenticated with `Authorization: Bearer` (API/OAuth/CLI token)
 *   may use an unlisted Host: the attacker behind DNS rebinding does not have
 *   the token, so it is accepted and a warning is logged once per hostname
 *   (hostname only, never the token);
 * - cookie/session-authenticated requests (no Bearer header) stay strict.
 *
 * Origin policy (all eras): a present Origin must be allowlisted or its host
 * (including port) must match the request Host; otherwise 403.
 * In-process Requests built without a Host header fall back to the URL host;
 * real HTTP requests always carry Host.
 */
function mcpHostOriginRejection(c: AppContext): Response | undefined {
	const request = c.req.raw;
	const hostHeader = request.headers.get("host") ?? new URL(request.url).host;
	const parsedHost = parseHostHeader(hostHeader);
	const host = validateHostHeader(hostHeader, c.env.config.mcpAllowedHosts);
	if (!host.ok) {
		if (!parsedHost) {
			return mcpForbidden(c, host.message);
		}
		if (isLiteralIpHostname(parsedHost.hostname)) {
			// Literal IPs cannot be DNS-rebinding names; accept them as Hosts.
		} else if (isBearerAuthorized(request)) {
			warnHostOutsideAllowlist(c, parsedHost.hostname);
		} else {
			return mcpForbidden(c, host.message);
		}
	}
	const originHeader = request.headers.get("origin");
	if (
		originHeader !== undefined &&
		originHeader !== null &&
		originHeader !== ""
	) {
		const origin = validateOriginHeader(
			originHeader,
			c.env.config.mcpAllowedHosts,
		);
		if (!origin.ok && !originMatchesHost(originHeader, parsedHost)) {
			return mcpForbidden(c, origin.message);
		}
	}
	return undefined;
}

function mcpPayloadTooLarge(c: AppContext): Response {
	return c.json(
		{
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message: `Payload Too Large: Request body must not exceed ${MCP_MAX_REQUEST_BODY_BYTES} bytes`,
			},
			id: null,
		},
		413,
	);
}

function legacyResponseTooLarge(): Response {
	return Response.json(
		{
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message: `MCP legacy response exceeds the ${MCP_MAX_LEGACY_RESPONSE_BYTES}-byte JSON buffer limit.`,
			},
			id: null,
		},
		{ status: 500 },
	);
}

/**
 * The v2 legacy fallback streams responses over SSE, while v1 (and this
 * server's documented JSON contract) answered legacy POSTs with a single JSON
 * body. Collect the legacy SSE event(s), bounded by
 * MCP_MAX_LEGACY_RESPONSE_BYTES, and return the same JSON payload the v1
 * transport produced with `enableJsonResponse: true`.
 */
export async function legacySseToJson(response: Response): Promise<Response> {
	const contentType = response.headers.get("content-type") ?? "";
	if (!contentType.includes("text/event-stream")) return response;
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MCP_MAX_LEGACY_RESPONSE_BYTES) {
		try {
			await response.body?.cancel();
		} catch {
			// Best effort; the oversized stream is discarded either way.
		}
		return legacyResponseTooLarge();
	}
	let text = "";
	if (response.body) {
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let total = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!value) continue;
				total += value.byteLength;
				if (total > MCP_MAX_LEGACY_RESPONSE_BYTES) {
					await reader.cancel().catch(() => {});
					serverLogger.warn("MCP legacy response exceeds JSON buffer limit", {
						limit_bytes: MCP_MAX_LEGACY_RESPONSE_BYTES,
					});
					return legacyResponseTooLarge();
				}
				text += decoder.decode(value, { stream: true });
			}
			text += decoder.decode();
		} finally {
			reader.releaseLock();
		}
	}
	const messages: unknown[] = [];
	for (const line of text.split("\n")) {
		if (!line.startsWith("data:")) continue;
		const data = line.slice(5).trim();
		if (!data) continue;
		try {
			messages.push(JSON.parse(data));
		} catch {
			// Ignore non-JSON frames; the legacy transport only emits JSON data.
		}
	}
	if (messages.length === 0) {
		const headers = new Headers(response.headers);
		headers.delete("content-length");
		return new Response(text, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	}
	const headers = new Headers(response.headers);
	headers.set("content-type", "application/json");
	headers.delete("content-length");
	return new Response(
		JSON.stringify(messages.length === 1 ? messages[0] : messages),
		{ status: response.status, headers },
	);
}

/**
 * Builds the `POST /mcp` handler. Stateless: a fresh McpServer is constructed
 * per request by the v2 `createMcpHandler` factory (no `Mcp-Session-Id`, no
 * server-to-client push streams), serving modern 2026-07-28 requests and,
 * unless MCP_LEGACY_CLIENTS=reject, 2025-era clients from the same tools.
 */
export function createMcpPostRoute(appLike: AppRequester) {
	return async (c: AppContext) => {
		// Early reject before any body read (and before isLegacyRequest clones).
		const contentLength = Number(c.req.header("content-length"));
		if (
			Number.isFinite(contentLength) &&
			contentLength > MCP_MAX_REQUEST_BODY_BYTES
		) {
			return mcpPayloadTooLarge(c);
		}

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

		const rejected = mcpHostOriginRejection(c);
		if (rejected) return rejected;

		const loopback = buildLoopback(appLike, c);
		const simulatePolicy = await resolveSimulationPolicy(c.env.config.simulate);
		const legacyClients = c.env.config.mcpLegacyClients;
		// Decide the era before the handler consumes the body; isLegacyRequest
		// reads an internal clone so the request stays readable for the handler.
		const request = c.req.raw;
		const legacyRequest =
			legacyClients === "stateless" &&
			(await isLegacyRequest(request, undefined, {
				maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
			}));
		const handler = createMcpHandler(
			() =>
				buildMcpServer({
					loopback,
					docsIndexPath: c.env.config.docsIndexPath,
					// mcpAuth resolved the credential; tools enforce scopes per call.
					scopes: auth.scopes,
					consumeRateLimit: createToolRateLimiter(
						c.env.config.mcpRateLimits,
						identity,
					),
					identity,
					userId: c.get("user").id,
					planTokens: new PlanTokenStore(c.env.DB, c.env.config.apiTokenSecret),
					simulate: simulatePolicy,
				}),
			{
				legacy: legacyClients,
				maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
				// Plain JSON responses - fitting for a stateless server with no
				// server-initiated push, and simpler for every client to consume.
				responseMode: "json",
				// The SDK logs a warning per handler when responseMode is 'json';
				// keep it quiet and report only rejected requests at debug level.
				logger: {},
				onerror: (error) => {
					serverLogger.debug("MCP request rejected", {
						error: error.message,
					});
				},
			},
		);
		const res = await handler.fetch(request);
		return legacyRequest ? legacySseToJson(res) : res;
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
