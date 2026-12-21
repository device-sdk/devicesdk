import { createHash } from "node:crypto";

export const MAX_CIMD_REDIRECT_URIS = 10;
export const MAX_CIMD_REDIRECT_URI_LENGTH = 2048;
export const MAX_CIMD_CLIENT_NAME_LENGTH = 200;

const SUPPORTED_GRANT_TYPES = ["authorization_code"] as const;
const SUPPORTED_RESPONSE_TYPES = ["code"] as const;

export interface CimdClientMetadata {
	client_id: string;
	client_name: string;
	redirect_uris: string[];
	grant_types: ["authorization_code"];
	response_types: ["code"];
	token_endpoint_auth_method: "none";
}

export type CimdDocumentValidation =
	| { ok: true; metadata: CimdClientMetadata; hash: string }
	| { ok: false; reason: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
	return Object.hasOwn(obj, key);
}

function fail(reason: string): { ok: false; reason: string } {
	return { ok: false, reason };
}

function hasRawUrlControlOrSpace(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f || value[i] === "\\") return true;
	}
	return false;
}

function hasControlCharacter(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/** Returns the literal authority host part (no port, no userinfo). */
function rawHttpLoopbackHost(raw: string): string | null {
	if (!raw.startsWith("http://")) return null;
	const rest = raw.slice("http://".length);
	const slash = rest.indexOf("/");
	const authority = slash === -1 ? rest : rest.slice(0, slash);
	if (!authority || authority.includes("@")) return null;
	if (authority.startsWith("[")) {
		const end = authority.indexOf("]");
		if (end === -1) return null;
		const host = authority.slice(0, end + 1);
		const remainder = authority.slice(end + 1);
		if (remainder !== "" && !/^:\d+$/.test(remainder)) return null;
		return host;
	}
	const colon = authority.lastIndexOf(":");
	if (colon !== -1) {
		if (authority.indexOf(":") !== colon) return null;
		const host = authority.slice(0, colon);
		const port = authority.slice(colon + 1);
		if (!/^\d+$/.test(port)) return null;
		return host;
	}
	return authority;
}

/**
 * Strict CIMD redirect URI policy: https anywhere, or http only on a literal
 * loopback IP (`127.0.0.1` or `[::1]`). `localhost` is deliberately rejected
 * for CIMD (it can be remapped by hosts/DNS); legacy DCR keeps its old policy.
 */
export function isValidCimdRedirectUri(raw: string): boolean {
	if (
		typeof raw !== "string" ||
		raw.length === 0 ||
		raw.length > MAX_CIMD_REDIRECT_URI_LENGTH
	) {
		return false;
	}
	if (hasRawUrlControlOrSpace(raw) || raw.includes("#")) return false;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return false;
	}
	if (url.username || url.password || url.hash) return false;
	if (url.protocol === "https:") {
		return url.hostname.length > 0;
	}
	if (url.protocol === "http:") {
		const host = rawHttpLoopbackHost(raw);
		if (host !== "127.0.0.1" && host !== "[::1]") return false;
		return (
			url.hostname === "127.0.0.1" || url.hostname.toLowerCase() === "[::1]"
		);
	}
	return false;
}

/** True when a redirect URI targets a loopback literal (for the consent warning). */
export function isLoopbackRedirectUri(raw: string): boolean {
	if (!isValidCimdRedirectUri(raw)) return false;
	const url = new URL(raw);
	return url.protocol === "http:" && rawHttpLoopbackHost(raw) !== null;
}

/**
 * Compares a requested redirect_uri against a metadata-document redirect_uri.
 * Exact literal match everywhere, except loopback http URIs where any port is
 * allowed per RFC 8252 section 7.3 (everything else still matches literally).
 */
export function matchCimdRedirectUri(
	registeredRaw: string,
	requestedRaw: string,
): boolean {
	if (!isValidCimdRedirectUri(registeredRaw)) return false;
	if (!isValidCimdRedirectUri(requestedRaw)) return false;
	if (registeredRaw === requestedRaw) return true;
	const registered = new URL(registeredRaw);
	const requested = new URL(requestedRaw);
	if (registered.protocol !== "http:" || requested.protocol !== "http:") {
		return false;
	}
	const registeredHost = rawHttpLoopbackHost(registeredRaw);
	const requestedHost = rawHttpLoopbackHost(requestedRaw);
	if (!registeredHost || registeredHost !== requestedHost) return false;
	return (
		registered.protocol === requested.protocol &&
		registered.hostname.toLowerCase() === requested.hostname.toLowerCase() &&
		registered.pathname === requested.pathname &&
		registered.search === requested.search
	);
}

function isForbiddenSymmetricAuthMethod(method: string): boolean {
	const value = method.toLowerCase();
	return (
		value.startsWith("client_secret") ||
		value === "client_secret_basic" ||
		value === "client_secret_post" ||
		value === "client_secret_jwt"
	);
}

function validateJwks(
	value: unknown,
): { ok: true } | { ok: false; reason: string } {
	if (!isPlainRecord(value) || !Array.isArray(value.keys)) {
		return fail("invalid_jwks");
	}
	for (const key of value.keys) {
		if (!isPlainRecord(key)) return fail("invalid_jwks");
		const kty = key.kty;
		if (typeof kty === "string" && kty.toLowerCase() === "oct") {
			return fail("private_key_material");
		}
		for (const field of ["d", "p", "q", "dp", "dq", "qi", "oth", "k"]) {
			if (hasOwn(key, field)) return fail("private_key_material");
		}
	}
	return { ok: true };
}

function validateAuthMethods(
	obj: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
	const hasSingle = hasOwn(obj, "token_endpoint_auth_method");
	const hasPlural = hasOwn(obj, "token_endpoint_auth_methods_supported");
	if (!hasSingle && !hasPlural) {
		// Per section 5 of the draft: neither property means `none`.
		return { ok: true };
	}
	if (hasSingle) {
		const single = obj.token_endpoint_auth_method;
		if (typeof single !== "string" || single !== "none") {
			return fail("unsupported_auth_method");
		}
	}
	if (hasPlural) {
		const plural = obj.token_endpoint_auth_methods_supported;
		if (
			!Array.isArray(plural) ||
			plural.length === 0 ||
			!plural.every((item) => typeof item === "string" && item.length > 0)
		) {
			return fail("unsupported_auth_method");
		}
		const methods = plural as string[];
		if (methods.some(isForbiddenSymmetricAuthMethod)) {
			return fail("forbidden_secret");
		}
		if (!methods.includes("none")) {
			return fail("unsupported_auth_method");
		}
		if (
			hasSingle &&
			typeof obj.token_endpoint_auth_method === "string" &&
			!methods.includes(obj.token_endpoint_auth_method)
		) {
			return fail("unsupported_auth_method");
		}
	}
	return { ok: true };
}

function intersectTypes(
	value: unknown,
	supported: readonly string[],
	reason: string,
): string[] | { ok: false; reason: string } {
	if (value === undefined) return [...supported];
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every((item) => typeof item === "string" && item.length > 0)
	) {
		return fail(reason);
	}
	const declared = new Set(value as string[]);
	const intersection = supported.filter((item) => declared.has(item));
	if (intersection.length === 0) return fail(reason);
	return intersection;
}

export function metadataHash(metadata: CimdClientMetadata): string {
	const canonical = JSON.stringify({
		client_id: metadata.client_id,
		client_name: metadata.client_name,
		redirect_uris: metadata.redirect_uris,
		grant_types: metadata.grant_types,
		response_types: metadata.response_types,
		token_endpoint_auth_method: metadata.token_endpoint_auth_method,
	});
	return createHash("sha256").update(canonical).digest("hex");
}

/** Validates a fetched Client ID Metadata Document (section 4 of the draft). */
export function validateCimdDocument(
	rawClientId: string,
	document: unknown,
): CimdDocumentValidation {
	if (!isPlainRecord(document)) return fail("invalid_document");

	if (
		!hasOwn(document, "client_id") ||
		typeof document.client_id !== "string"
	) {
		return fail("client_id_mismatch");
	}
	// Literal simple string comparison; never normalize either side.
	if (document.client_id !== rawClientId) return fail("client_id_mismatch");

	if (
		!hasOwn(document, "client_name") ||
		typeof document.client_name !== "string"
	) {
		return fail("missing_client_name");
	}
	const clientName = document.client_name.trim();
	if (
		clientName.length === 0 ||
		clientName.length > MAX_CIMD_CLIENT_NAME_LENGTH ||
		hasControlCharacter(clientName)
	) {
		return fail("invalid_client_name");
	}

	if (
		!hasOwn(document, "redirect_uris") ||
		!Array.isArray(document.redirect_uris)
	) {
		return fail("missing_redirect_uris");
	}
	const redirectUris = document.redirect_uris;
	if (
		redirectUris.length === 0 ||
		redirectUris.length > MAX_CIMD_REDIRECT_URIS
	) {
		return fail("invalid_redirect_uris");
	}
	for (const redirectUri of redirectUris) {
		if (
			typeof redirectUri !== "string" ||
			!isValidCimdRedirectUri(redirectUri)
		) {
			return fail("invalid_redirect_uri");
		}
	}

	for (const key of Object.keys(document)) {
		if (key.toLowerCase().startsWith("client_secret")) {
			return fail("forbidden_secret");
		}
		if (key.toLowerCase() === "private_key") {
			return fail("private_key_material");
		}
	}

	if (hasOwn(document, "jwks") && hasOwn(document, "jwks_uri")) {
		return fail("jwks_conflict");
	}
	if (hasOwn(document, "jwks")) {
		const jwks = validateJwks(document.jwks);
		if (!jwks.ok) return jwks;
	}
	if (hasOwn(document, "jwks_uri")) {
		if (
			typeof document.jwks_uri !== "string" ||
			document.jwks_uri.length === 0
		) {
			return fail("invalid_jwks_uri");
		}
		let jwksUrl: URL;
		try {
			jwksUrl = new URL(document.jwks_uri);
		} catch {
			return fail("invalid_jwks_uri");
		}
		if (
			jwksUrl.protocol !== "https:" ||
			jwksUrl.username ||
			jwksUrl.password ||
			jwksUrl.hash
		) {
			return fail("invalid_jwks_uri");
		}
	}

	const authMethods = validateAuthMethods(document);
	if (!authMethods.ok) return authMethods;

	const grantTypes = intersectTypes(
		hasOwn(document, "grant_types") ? document.grant_types : undefined,
		SUPPORTED_GRANT_TYPES,
		"unsupported_grant_types",
	);
	if (!Array.isArray(grantTypes)) return grantTypes;
	const responseTypes = intersectTypes(
		hasOwn(document, "response_types") ? document.response_types : undefined,
		SUPPORTED_RESPONSE_TYPES,
		"unsupported_response_types",
	);
	if (!Array.isArray(responseTypes)) return responseTypes;

	const metadata: CimdClientMetadata = {
		client_id: document.client_id,
		client_name: clientName,
		redirect_uris: redirectUris as string[],
		grant_types: ["authorization_code"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	};
	return { ok: true, metadata, hash: metadataHash(metadata) };
}
