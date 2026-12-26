/**
 * Token scopes (see plans/016 F1.1).
 *
 * Every credential that authenticates against the REST API resolves to a set
 * of scopes, and every route declares the single scope it requires
 * (`foundation/routeScopes.ts`). `admin` is a superset: a token holding it
 * satisfies every check and is stored as the lone scope.
 *
 * There is deliberately no legacy path: tokens created before the scopes
 * migration are deleted, and a row with an empty scope set is rejected with
 * `token_scope_missing` instead of being treated as admin.
 */

export const TOKEN_SCOPES = [
	"read",
	"write",
	"hardware",
	// Bound to one device: only that device's WebSocket may use it. Never
	// grantable to user API tokens or OAuth clients.
	"device",
	"admin",
] as const;

export type Scope = (typeof TOKEN_SCOPES)[number];

export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
	read: "Read projects, devices, logs, metrics, scripts and env var keys.",
	write:
		"Create/update projects, devices, env vars and script versions, and deploy them.",
	hardware:
		"Send physical commands to devices (GPIO, I2C, reboot, ...) and download patched firmware.",
	device:
		"Device firmware credential bound to one device: it can only open that device's WebSocket.",
	admin:
		"Everything above, plus deleting projects/devices/account and managing tokens.",
};

/** Scopes a user can grant to a hand-made API token (`device` is firmware-only). */
export const API_TOKEN_GRANTABLE_SCOPES = [
	"read",
	"write",
	"hardware",
	"admin",
] as const;

/** Scopes an OAuth client may request; `admin` is never grantable via OAuth. */
export const OAUTH_GRANTABLE_SCOPES = ["read", "write", "hardware"] as const;
export type OauthScope = (typeof OAUTH_GRANTABLE_SCOPES)[number];

/** Default for API tokens created without an explicit scope list. */
export const DEFAULT_API_TOKEN_SCOPES: Scope[] = ["read", "write"];
/** Default scopes requested when an OAuth client omits the `scope` parameter. */
export const DEFAULT_OAUTH_SCOPES: OauthScope[] = ["read", "write"];

export interface RequestAuth {
	/** How the caller authenticated. Sessions and CLI tokens are admin. */
	kind: "session" | "cli" | "api" | "device";
	scopes: Scope[];
	/** Present only for `kind: "device"`: the (project, device) it is bound to. */
	device?: { projectId: string; deviceId: string };
	/** Row id for token credentials; the device socket re-checks it on open. */
	tokenId?: string;
}

export function isScope(value: unknown): value is Scope {
	return (
		typeof value === "string" &&
		(TOKEN_SCOPES as readonly string[]).includes(value)
	);
}

export function isOauthScope(value: unknown): value is OauthScope {
	return (
		typeof value === "string" &&
		(OAUTH_GRANTABLE_SCOPES as readonly string[]).includes(value)
	);
}

/**
 * Parses a stored scope value. Accepts comma- or space-separated lists (the
 * database stores canonical comma-separated values, OAuth uses spaces on the
 * wire). Unknown entries are dropped rather than trusted.
 */
export function parseScopeList(value: string | null | undefined): Scope[] {
	if (!value) return [];
	const seen = new Set<Scope>();
	for (const part of value.split(/[,\s]+/)) {
		if (isScope(part)) seen.add(part);
	}
	return normalizeScopes([...seen]);
}

/**
 * Canonicalizes a scope set: `admin` collapses to itself (it implies the
 * rest), duplicates are removed, and the remaining scopes use a stable order
 * so stored values compare cleanly.
 */
export function normalizeScopes(scopes: readonly Scope[]): Scope[] {
	if (scopes.includes("admin")) return ["admin"];
	const order = TOKEN_SCOPES.filter((scope) => scope !== "admin");
	return order.filter((scope) => scopes.includes(scope));
}

export function serializeScopes(scopes: readonly Scope[]): string {
	return normalizeScopes(scopes).join(",");
}

/** OAuth wire format for the `scope` parameter (RFC 6749: space-delimited). */
export function formatScopeListForWire(scopes: readonly Scope[]): string {
	return normalizeScopes(scopes).join(" ");
}

export function hasScope(granted: readonly Scope[], required: Scope): boolean {
	return granted.includes("admin") || granted.includes(required);
}

/** Human-readable hint appended to a 403 so agents know how to unblock. */
export function scopeHint(required: Scope, granted: readonly Scope[]): string {
	const have = granted.length > 0 ? granted.join(", ") : "none";
	const ask =
		required === "device"
			? "Only a firmware credential for this device can connect: download the device firmware again (or rotate its token) and reflash it."
			: required === "admin"
				? "Only the account owner can grant `admin`: use the dashboard (a browser session) " +
					"or create an API token with the `admin` scope on the dashboard's API Tokens page. " +
					"OAuth can never grant admin."
				: `Create an API token with the \`${required}\` scope on the dashboard's API Tokens page, ` +
					`or, for MCP, restart the OAuth flow and grant \`${required}\` on the consent screen.`;
	return (
		`This token has the scopes [${have}] but this action needs \`${required}\`. ` +
		`${ask} Prefer a token scoped to this task over an admin token.`
	);
}
