import type { AppContext } from "../types";

const LOOPBACK_IPV4 = /^127(\.\d{1,3}){3}$/;

/** True for localhost, *.localhost, 127.0.0.0/8 and ::1. */
export function isLoopbackHostname(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	return (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host === "::1" ||
		LOOPBACK_IPV4.test(host)
	);
}

/**
 * Whether this request reached the server over a transport OAuth/MCP discovery
 * may use (plans/016 F1.4).
 *
 * - `https:` (the server itself terminates TLS, or the URL was rewritten by a
 *   trusted proxy) is secure.
 * - Loopback is secure: the MCP spec (and OAuth 2.1) exempt localhost from the
 *   HTTPS requirement, and this server's own CLI/dashboard use it.
 * - Otherwise, `X-Forwarded-Proto: https` counts only when TRUST_PROXY is on -
 *   without it any client could forge the header and re-enable OAuth on plain
 *   HTTP. There is deliberately no env override to force OAuth over insecure
 *   HTTP.
 */
export function requestUsesHttps(c: AppContext): boolean {
	const url = new URL(c.req.url);
	if (url.protocol === "https:") return true;
	if (isLoopbackHostname(url.hostname)) return true;

	if (c.env.config.trustProxy) {
		const forwarded = c.req
			.header("x-forwarded-proto")
			?.split(",")[0]
			?.trim()
			.toLowerCase();
		if (forwarded === "https") return true;
	}

	return false;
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
