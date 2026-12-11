import type { AppContext } from "../types";

const LOOPBACK_IPV4 = /^127(\.\d{1,3}){3}$/;

/**
 * True for loopback addresses as reported by the socket / proxy chain.
 * Accepts IPv4, IPv6 `::1` and IPv4-mapped IPv6 (`::ffff:127.0.0.1`).
 */
export function isLoopbackAddress(address: string): boolean {
	const value = address.trim().toLowerCase();
	if (value === "::1") return true;
	if (value.startsWith("::ffff:")) return isLoopbackAddress(value.slice(7));
	return LOOPBACK_IPV4.test(value);
}

export interface TransportInput {
	/** `url.protocol` of the request URL. */
	protocol: string;
	/** Remote address of the TCP peer (NEVER the Host header). */
	remoteIp: string | null;
	trustProxy: boolean;
	/** Raw `X-Forwarded-Proto` header, if any. */
	forwardedProto?: string;
	/** Raw `X-Forwarded-For` header, if any. */
	forwardedFor?: string;
}

function firstForwardedValue(value: string | undefined): string | undefined {
	const first = value?.split(",")[0]?.trim().toLowerCase();
	return first ? first : undefined;
}

/**
 * Decides whether this request reached the server over a transport OAuth/MCP
 * discovery may use (plans/016 F1.4).
 *
 * - `https:` is always secure (server-terminated TLS or a rewritten URL).
 * - Forwarded headers are only consulted with TRUST_PROXY. When
 *   `X-Forwarded-Proto` is present its first value prevails: `https` is secure,
 *   anything else (e.g. `http`) is not, even if the TCP peer is loopback. That
 *   closes the "local nginx on 127.0.0.1 serving external traffic with a
 *   rewritten Host" hole.
 * - Without `X-Forwarded-Proto`, loopback counts only when the *real client*
 *   is loopback too: the TCP peer must be loopback and, if `X-Forwarded-For` is
 *   present, its first value must be loopback as well.
 * - The Host header is never used: it is attacker-controlled.
 */
export function isSecureTransport(input: TransportInput): boolean {
	if (input.protocol === "https:") return true;

	const forwardedProto = input.trustProxy
		? firstForwardedValue(input.forwardedProto)
		: undefined;
	if (forwardedProto !== undefined) return forwardedProto === "https";

	// Without TRUST_PROXY (or without X-Forwarded-Proto) only the real socket
	// address can make this secure.
	if (!input.remoteIp || !isLoopbackAddress(input.remoteIp)) return false;

	const forwardedFor = input.trustProxy
		? firstForwardedValue(input.forwardedFor)
		: undefined;
	if (forwardedFor !== undefined) return isLoopbackAddress(forwardedFor);

	return true;
}

/**
 * Remote address of this request's TCP peer. `server.requestIP` returns null
 * for in-process `app.request()` calls (tests); the test harness injects
 * `env.remoteIpResolver` instead. Missing information fails closed.
 */
function defaultRemoteIp(c: AppContext): string | null {
	if (c.env.remoteIpResolver) return c.env.remoteIpResolver(c.req.raw);
	const server = c.env.server;
	if (!server) return null;
	try {
		return server.requestIP(c.req.raw)?.address ?? null;
	} catch {
		return null;
	}
}

/** {@link isSecureTransport} for a live Hono context. */
export function requestUsesHttps(c: AppContext): boolean {
	return isSecureTransport({
		protocol: new URL(c.req.url).protocol,
		remoteIp: defaultRemoteIp(c),
		trustProxy: c.env.config.trustProxy,
		forwardedProto: c.req.header("x-forwarded-proto"),
		forwardedFor: c.req.header("x-forwarded-for"),
	});
}

/**
 * Actionable refusal for the OAuth/MCP discovery + protocol endpoints when the
 * request is plain HTTP on a non-loopback host. MCP clients should fall back
 * to a static scoped API token in `Authorization: Bearer`.
 */
export function oauthRequiresHttpsResponse(c: AppContext) {
	return c.json(
		{
			success: false,
			error:
				"OAuth and MCP discovery require HTTPS. This server is being reached over plain HTTP.",
			code: "oauth_requires_https",
			hint:
				"Use an API token with scopes in `Authorization: Bearer <token>` (create one on the " +
				"dashboard's Tokens page; read+write is the default), or serve this server over HTTPS " +
				"(reverse proxy, Tailscale, or a certificate on the server).",
			docs: "https://docs.devicesdk.com/guides/self-hosting/#mcp-over-the-lan-static-token-or-https",
		},
		403,
	);
}

/** Middleware gate for every OAuth/MCP discovery and protocol endpoint. */
export async function requireHttpsForOAuth(
	c: AppContext,
	next: () => Promise<void>,
) {
	if (requestUsesHttps(c)) {
		await next();
		return;
	}
	return oauthRequiresHttpsResponse(c);
}

/**
 * `/.well-known/*` gate: only the OAuth-owned documents are HTTPS-only, so
 * unrelated well-known resources (agent skills, etc.) stay available. The
 * prefix check makes future `/.well-known/oauth-*` documents covered
 * automatically.
 */
export async function requireHttpsForOAuthWellKnown(
	c: AppContext,
	next: () => Promise<void>,
) {
	if (!c.req.path.startsWith("/.well-known/oauth-")) {
		await next();
		return;
	}
	return requireHttpsForOAuth(c, next);
}
