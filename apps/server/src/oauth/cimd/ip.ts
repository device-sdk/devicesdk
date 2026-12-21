/**
 * Binary IP address classification for the SSRF guard (RFC 6890).
 *
 * Range decisions are made on the parsed address bytes, never on textual
 * prefixes: "0fe8::1" is not in fe80::/10 and "192.168.evil.com" is not an IP.
 * Unparseable addresses are treated as forbidden (fail closed).
 */

export interface ParsedIp {
	family: 4 | 6;
	bytes: number[];
}

/** Strict dotted-quad IPv4 parser: decimal octets, no leading zeros. */
export function parseIpv4Octets(text: string): number[] | null {
	if (text.length === 0 || text.length > 15) return null;
	const parts = text.split(".");
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
		const value = Number(part);
		if (value > 255) return null;
		octets.push(value);
	}
	return octets;
}

/** Expands a complete IPv6 literal to its 16 bytes, or null. */
export function parseIpv6Bytes(text: string): number[] | null {
	const normalized = text.trim().toLowerCase();
	if (
		normalized.length === 0 ||
		normalized.length > 45 ||
		normalized.includes("%") ||
		normalized.includes(":::")
	) {
		return null;
	}
	const compressIndex = normalized.indexOf("::");
	if (compressIndex !== -1 && compressIndex !== normalized.lastIndexOf("::")) {
		return null;
	}

	const parseGroups = (chunk: string): number[] | null => {
		if (chunk === "") return [];
		const groups = chunk.split(":");
		const words: number[] = [];
		for (let i = 0; i < groups.length; i++) {
			const group = groups[i];
			if (group === "") return null;
			if (group.includes(".")) {
				if (i !== groups.length - 1) return null;
				const octets = parseIpv4Octets(group);
				if (!octets) return null;
				words.push((octets[0] << 8) | octets[1]);
				words.push((octets[2] << 8) | octets[3]);
				continue;
			}
			if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
			words.push(Number.parseInt(group, 16));
		}
		return words;
	};

	let words: number[];
	if (compressIndex === -1) {
		const all = parseGroups(normalized);
		if (!all || all.length !== 8) return null;
		words = all;
	} else {
		const head = parseGroups(normalized.slice(0, compressIndex));
		const tail = parseGroups(normalized.slice(compressIndex + 2));
		if (!head || !tail) return null;
		const explicit = head.length + tail.length;
		// "::" must stand for at least one zero group.
		if (explicit >= 8) return null;
		words = [...head, ...Array<number>(8 - explicit).fill(0), ...tail];
	}

	const bytes: number[] = [];
	for (const word of words) {
		bytes.push((word >> 8) & 0xff, word & 0xff);
	}
	return bytes;
}

/** Parses a bare IP literal (IPv6 may be wrapped in brackets). */
export function parseIpAddress(address: string): ParsedIp | null {
	let value = address.trim();
	if (value.startsWith("[") && value.endsWith("]")) {
		value = value.slice(1, -1);
	}
	if (value.includes(":")) {
		const bytes = parseIpv6Bytes(value);
		return bytes ? { family: 6, bytes } : null;
	}
	const octets = parseIpv4Octets(value);
	return octets ? { family: 4, bytes: octets } : null;
}

function isForbiddenIpv4(bytes: readonly number[]): boolean {
	const [a, b, c] = bytes;
	if (a === 0) return true; // 0.0.0.0/8 ("this network")
	if (a === 10) return true; // 10.0.0.0/8 private
	if (a === 100 && (b & 0xc0) === 64) return true; // 100.64.0.0/10 CGNAT
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local + metadata
	if (a === 172 && (b & 0xf0) === 16) return true; // 172.16.0.0/12 private
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
	if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
	if (a === 192 && b === 31 && c === 196) return true; // 192.31.196.0/24 AS112-v4
	if (a === 192 && b === 52 && c === 193) return true; // 192.52.193.0/24 AMT
	if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
	if (a === 192 && b === 175 && c === 48) return true; // 192.175.48.0/24 AS112-v4
	if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
	if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 documentation
	if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 documentation
	if ((a & 0xf0) === 224) return true; // 224.0.0.0/4 multicast
	if ((a & 0xf0) === 240) return true; // 240.0.0.0/4 reserved + broadcast
	return false;
}

function isForbiddenIpv6(bytes: readonly number[]): boolean {
	const b = bytes;
	// ::/96 (unspecified, loopback and IPv4-compatible addresses) all fail;
	// IPv4-mapped addresses are handled explicitly below.
	if (b.slice(0, 12).every((x) => x === 0)) return true;
	// ::ffff:0:0/96 IPv4-mapped. The embedded IPv4 is still inspected only for
	// clarity; the entire range is special-use and rejected.
	if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff)
		return true;
	// 64:ff9b::/96 NAT64 well-known prefix
	if (
		b[0] === 0x00 &&
		b[1] === 0x64 &&
		b[2] === 0xff &&
		b[3] === 0x9b &&
		b.slice(4, 12).every((x) => x === 0)
	)
		return true;
	// 64:ff9b:1::/48 local-use NAT64
	if (
		b[0] === 0x00 &&
		b[1] === 0x64 &&
		b[2] === 0xff &&
		b[3] === 0x9b &&
		b[4] === 0x00 &&
		b[5] === 0x01
	)
		return true;
	// 100::/64 discard-only
	if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0))
		return true;
	// 2001::/23 IETF protocol assignments (Teredo, benchmarking, ORCHID, ...)
	if (b[0] === 0x20 && b[1] === 0x01 && (b[2] & 0xfe) === 0x00) return true;
	// 2001:db8::/32 documentation
	if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8)
		return true;
	// 2002::/16 6to4
	if (b[0] === 0x20 && b[1] === 0x02) return true;
	// 3fff::/20 documentation (RFC 9637)
	if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0x00) return true;
	// 5f00::/16 SRv6 SIDs (RFC 9602)
	if (b[0] === 0x5f && b[1] === 0x00) return true;
	// fc00::/7 unique-local
	if ((b[0] & 0xfe) === 0xfc) return true;
	// fe80::/10 link-local and fec0::/10 deprecated site-local
	if (b[0] === 0xfe && (b[1] & 0x80) === 0x80) return true;
	// ff00::/8 multicast
	if (b[0] === 0xff) return true;
	return false;
}

/** True for loopback literals (127/8 or ::1); used only by the test harness. */
export function isLoopbackParsedIp(parsed: ParsedIp): boolean {
	if (parsed.family === 4) return parsed.bytes[0] === 127;
	return (
		parsed.bytes.slice(0, 15).every((x) => x === 0) && parsed.bytes[15] === 1
	);
}

/** True when the parsed address is in a forbidden special-use range. */
export function isForbiddenParsedIp(parsed: ParsedIp): boolean {
	if (parsed.family === 4) return isForbiddenIpv4(parsed.bytes);
	return isForbiddenIpv6(parsed.bytes);
}

/** Fail-closed string helper: invalid addresses count as forbidden. */
export function isForbiddenIp(address: string): boolean {
	const parsed = parseIpAddress(address);
	return parsed === null || isForbiddenParsedIp(parsed);
}

/** True only for a public, non-special-use IP address. */
export function isPublicIp(address: string): boolean {
	return !isForbiddenIp(address);
}
