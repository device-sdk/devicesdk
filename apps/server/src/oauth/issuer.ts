import type { AppContext } from "../types";

/**
 * Canonical issuer for OAuth metadata and RFC 9207 `iss` parameters.
 *
 * Only an https PUBLIC_URL becomes canonical (plans/024 F5.3): installs
 * without it keep the previous request-origin behaviour and emit no `iss`.
 */
export function oauthIssuer(c: AppContext): {
	issuer: string;
	canonical: boolean;
} {
	const configured = c.env.config.httpsIssuer;
	if (configured) return { issuer: configured, canonical: true };
	return { issuer: new URL(c.req.url).origin, canonical: false };
}

export function canonicalHttpsIssuer(c: AppContext): string | null {
	return c.env.config.httpsIssuer;
}
