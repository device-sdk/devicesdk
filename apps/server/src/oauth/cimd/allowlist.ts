import { parseIpAddress } from "./ip";

/**
 * Normalizes a hostname for the allowlist policy only (lowercase + IDNA via
 * the WHATWG URL parser). The literal `client_id` string is never replaced by
 * this value.
 */
export function normalizeCimdHostname(raw: string): string | null {
	const value = raw.trim();
	if (value.length === 0 || value.length > 253) return null;
	if (
		/[\s/\\@:?#[\]%]/.test(value) ||
		value.startsWith(".") ||
		value.endsWith(".") ||
		value.includes("..")
	) {
		return null;
	}
	let parsed: URL;
	try {
		parsed = new URL(`https://${value}/`);
	} catch {
		return null;
	}
	if (
		parsed.username ||
		parsed.password ||
		parsed.port !== "" ||
		parsed.pathname !== "/" ||
		parsed.search ||
		parsed.hash
	) {
		return null;
	}
	const hostname = parsed.hostname.toLowerCase();
	if (
		hostname.length === 0 ||
		hostname.length > 253 ||
		hostname.startsWith(".") ||
		hostname.endsWith(".") ||
		hostname.includes("..") ||
		hostname.includes("[") ||
		hostname.includes("]") ||
		parseIpAddress(hostname) !== null
	) {
		return null;
	}
	for (const label of hostname.split(".")) {
		if (
			label.length === 0 ||
			label.length > 63 ||
			!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
		) {
			return null;
		}
	}
	return hostname;
}

/**
 * Parses OAUTH_CIMD_ALLOWED_HOSTS:
 * - `*` allows every hostname explicitly;
 * - `*.suffix` allows only real subdomains (never the suffix apex itself and
 *   never `badexample.com` for suffix `example.com`);
 * - any other entry is an exact hostname.
 */
export function parseCimdAllowedHosts(raw: string | undefined): string[] {
	const tokens = (raw ?? "")
		.split(",")
		.map((token) => token.trim())
		.filter((token) => token.length > 0);
	const allowed = new Set<string>();
	for (const token of tokens) {
		if (token === "*") {
			allowed.add("*");
			continue;
		}
		if (token.startsWith("*.")) {
			const suffixRaw = token.slice(2);
			if (suffixRaw.includes("*")) {
				throw new Error(
					`Invalid OAUTH_CIMD_ALLOWED_HOSTS entry "${token}": expected exact host, *.suffix or *`,
				);
			}
			const suffix = normalizeCimdHostname(suffixRaw);
			if (!suffix) {
				throw new Error(
					`Invalid OAUTH_CIMD_ALLOWED_HOSTS entry "${token}": expected exact host, *.suffix or *`,
				);
			}
			allowed.add(`*.${suffix}`);
			continue;
		}
		if (token.includes("*")) {
			throw new Error(
				`Invalid OAUTH_CIMD_ALLOWED_HOSTS entry "${token}": expected exact host, *.suffix or *`,
			);
		}
		const exact = normalizeCimdHostname(token);
		if (!exact) {
			throw new Error(
				`Invalid OAUTH_CIMD_ALLOWED_HOSTS entry "${token}": expected exact host, *.suffix or *`,
			);
		}
		allowed.add(exact);
	}
	return [...allowed];
}

/** Checks a hostname against the parsed allowlist (normalizing only policy). */
export function isHostAllowedByPolicy(
	allowedHosts: readonly string[],
	hostnameRaw: string,
): boolean {
	const hostname = normalizeCimdHostname(hostnameRaw);
	if (!hostname) return false;
	for (const entry of allowedHosts) {
		if (entry === "*") return true;
		if (entry.startsWith("*.")) {
			const suffix = entry.slice(2);
			if (
				hostname.length > suffix.length + 1 &&
				hostname.endsWith(`.${suffix}`)
			) {
				return true;
			}
			continue;
		}
		if (hostname === entry) return true;
	}
	return false;
}
