import { normalizeCimdHostname } from "./allowlist";
import { parseIpAddress, parseIpv4Octets } from "./ip";

export const MAX_CLIENT_ID_LENGTH = 2048;

export interface ParsedCimdClientId {
	/** Original client_id string, used for literal comparisons and cache keys. */
	raw: string;
	/** WHATWG-parsed URL for fetching (hostname is ASCII/punycode). */
	url: URL;
	/** ASCII/punycode hostname used for DNS, SNI and policy checks. */
	hostnameAscii: string;
	/** Normalized hostname (lowercase + IDNA) for allowlist matching only. */
	policyHostname: string;
	/** Request path (no query; query components are rejected). */
	requestPath: string;
}

export interface CimdClientIdFailure {
	ok: false;
	code: string;
	hostname: string | null;
}

export type CimdClientIdResult =
	| { ok: true; value: ParsedCimdClientId }
	| CimdClientIdFailure;

/** Conservative hostname hint for logging; never returns path or query. */
function hostnameHint(raw: string): string | null {
	if (!raw.startsWith("https://")) return null;
	const rest = raw.slice("https://".length);
	const authority = rest.split(/[/?#]/, 1)[0] ?? "";
	if (!authority || authority.includes("@") || authority.includes("[")) {
		return null;
	}
	const host = authority.split(":")[0];
	if (!host || host.length > 253 || /[\s/\\]/.test(host)) return null;
	return host.toLowerCase();
}

function hasRawUrlControlOrSpace(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f || value[i] === "\\") return true;
	}
	return false;
}

function fail(raw: string, code: string): CimdClientIdFailure {
	return { ok: false, code, hostname: hostnameHint(raw) };
}

/**
 * True for any client_id that starts with the https scheme (case-insensitive).
 * Once true, the request is handled exclusively as CIMD (or rejected): there
 * is never a fallback to a dynamic registration row.
 */
export function isCimdClientIdCandidate(raw: string): boolean {
	return /^https:/i.test(raw);
}

/**
 * Validates a Client Identifier URL on the raw string, before any WHATWG
 * normalization, so literal comparisons and dot-segment/port checks cannot be
 * altered by URL canonicalization.
 */
export function parseCimdClientId(raw: unknown): CimdClientIdResult {
	if (typeof raw !== "string") {
		return { ok: false, code: "invalid_client_id", hostname: null };
	}
	if (raw.length === 0 || raw.length > MAX_CLIENT_ID_LENGTH) {
		return fail(raw, "invalid_client_id");
	}
	// Reject whitespace/control characters and backslashes (WHATWG would treat
	// backslashes as path separators in special URLs, creating a parser
	// differential against the raw checks below).
	if (hasRawUrlControlOrSpace(raw)) {
		return fail(raw, "invalid_client_id");
	}
	if (!raw.startsWith("https://")) {
		return fail(raw, "invalid_scheme");
	}
	if (raw.includes("#")) return fail(raw, "fragment_not_allowed");
	// The draft says SHOULD NOT contain a query; this server applies the
	// stricter policy and rejects it, keeping literal comparisons unambiguous.
	if (raw.includes("?")) return fail(raw, "query_not_allowed");

	const schemeLength = "https://".length;
	const slashIndex = raw.indexOf("/", schemeLength);
	if (slashIndex === -1) return fail(raw, "missing_path");
	const authority = raw.slice(schemeLength, slashIndex);
	const rawPath = raw.slice(slashIndex);
	if (rawPath.length <= 1 || rawPath.replaceAll("/", "") === "") {
		return fail(raw, "root_or_empty_path");
	}
	if (authority.length === 0) return fail(raw, "invalid_host");
	if (authority.includes("@")) return fail(raw, "userinfo_not_allowed");
	if (authority.includes("[") || authority.includes("]")) {
		return fail(raw, "ip_literal_not_allowed");
	}

	let hostPart = authority;
	const firstColon = authority.indexOf(":");
	if (firstColon !== -1) {
		if (firstColon !== authority.lastIndexOf(":")) {
			return fail(raw, "ip_literal_not_allowed");
		}
		hostPart = authority.slice(0, firstColon);
		const port = authority.slice(firstColon + 1);
		if (port !== "443") {
			return fail(raw, "port_not_allowed");
		}
	}
	if (hostPart.length === 0) return fail(raw, "invalid_host");
	if (parseIpv4Octets(hostPart) !== null) {
		return fail(raw, "ip_literal_not_allowed");
	}

	for (const segment of rawPath.slice(1).split("/")) {
		if (segment === "." || segment === "..") {
			return fail(raw, "dot_segment_not_allowed");
		}
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			return fail(raw, "invalid_path");
		}
		if (decoded === "." || decoded === "..") {
			return fail(raw, "dot_segment_not_allowed");
		}
	}

	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return fail(raw, "invalid_url");
	}
	if (url.protocol !== "https:") return fail(raw, "invalid_scheme");
	if (url.username || url.password) return fail(raw, "userinfo_not_allowed");
	if (url.hash) return fail(raw, "fragment_not_allowed");
	if (url.search) return fail(raw, "query_not_allowed");
	if (url.port !== "") return fail(raw, "port_not_allowed");
	if (!url.hostname) return fail(raw, "invalid_host");
	if (
		url.hostname.includes("[") ||
		url.hostname.includes("]") ||
		parseIpAddress(url.hostname) !== null
	) {
		return fail(raw, "ip_literal_not_allowed");
	}
	const policyHostname = normalizeCimdHostname(url.hostname);
	if (!policyHostname) return fail(raw, "invalid_host");
	if (url.pathname === "/" || url.pathname.length <= 1) {
		return fail(raw, "root_or_empty_path");
	}

	return {
		ok: true,
		value: {
			raw,
			url,
			hostnameAscii: url.hostname.toLowerCase(),
			policyHostname,
			requestPath: url.pathname,
		},
	};
}
