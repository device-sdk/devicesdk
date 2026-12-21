import type { AppContext } from "../types";
import { oauthIssuer } from "./issuer";

/**
 * RFC 9728 OAuth protected resource metadata. Unauthenticated, so a 401 from
 * /mcp (see foundation/auth.ts's mcpAuth) can point clients here via
 * WWW-Authenticate to bootstrap OAuth discovery.
 */
export function protectedResourceMetadata(c: AppContext) {
	const { issuer } = oauthIssuer(c);
	return c.json({
		resource: `${issuer}/mcp`,
		authorization_servers: [issuer],
		bearer_methods_supported: ["header"],
		scopes_supported: ["read", "write", "hardware"],
	});
}

/**
 * RFC 8414 OAuth authorization server metadata. The issuer and every endpoint
 * URL use the configured https PUBLIC_URL when present, otherwise they are
 * derived from the incoming request so this works unmodified for
 * devicesdk.local, a bare LAN IP, or a reverse-proxied hostname.
 */
export function authorizationServerMetadata(c: AppContext) {
	const { issuer, canonical } = oauthIssuer(c);
	const body: Record<string, unknown> = {
		issuer,
		authorization_endpoint: `${issuer}/oauth/authorize`,
		token_endpoint: `${issuer}/oauth/token`,
		registration_endpoint: `${issuer}/oauth/register`,
		response_types_supported: ["code"],
		grant_types_supported: ["authorization_code"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: ["none"],
		// `admin` is intentionally absent: OAuth tokens can never be admin and
		// the consent screen refuses to grant more than these.
		scopes_supported: ["read", "write", "hardware"],
	};
	if (c.env.config.oauthCimd.enabled) {
		// Advertised only when the feature is actually enabled; DCR remains
		// advertised above for backwards compatibility (deprecated by MCP).
		body.client_id_metadata_document_supported = true;
	}
	if (canonical) {
		// RFC 9207: `iss` is added to every authorization redirect when the
		// installation has a canonical https issuer (PUBLIC_URL https).
		body.authorization_response_iss_parameter_supported = true;
	}
	return c.json(body);
}
