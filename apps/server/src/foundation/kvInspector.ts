import {
	KV_INSPECTOR_MAX_KEY_LENGTH,
	KV_INSPECTOR_MAX_VALUE_BYTES,
} from "./consts";

/**
 * Pure helpers for the read-only KV inspector (plans/021 I11).
 *
 * Cursors are opaque, versioned and canonical base64url encodings of the last
 * returned key, so malformed/forged strings are rejected instead of silently
 * starting at an arbitrary position. Values are returned as the raw stored
 * JSON text, truncated by UTF-8 bytes without splitting a code point, with an
 * explicit `truncated` flag and the original byte size.
 */
const CURSOR_PREFIX = "kv1.";

export interface TruncatedKvValue {
	value: string | null;
	truncated: boolean;
	value_bytes: number;
}

export function encodeKvCursor(key: string): string {
	return `${CURSOR_PREFIX}${Buffer.from(key, "utf8").toString("base64url")}`;
}

export function decodeKvCursor(raw: string): string | null {
	if (!raw.startsWith(CURSOR_PREFIX)) return null;
	const encoded = raw.slice(CURSOR_PREFIX.length);
	if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
	try {
		const decoded = Buffer.from(encoded, "base64url");
		const key = decoded.toString("utf8");
		if (Buffer.from(key, "utf8").toString("base64url") !== encoded) {
			return null;
		}
		if (key.length === 0 || key.length > KV_INSPECTOR_MAX_KEY_LENGTH) {
			return null;
		}
		return key;
	} catch {
		return null;
	}
}

export function truncateKvValue(
	value: string | null,
	maxBytes: number = KV_INSPECTOR_MAX_VALUE_BYTES,
): TruncatedKvValue {
	if (value === null) {
		return { value: null, truncated: false, value_bytes: 0 };
	}
	const bytes = Buffer.from(value, "utf8");
	if (bytes.length <= maxBytes) {
		return { value, truncated: false, value_bytes: bytes.length };
	}
	let cut = maxBytes;
	// Do not split a multi-byte UTF-8 sequence: walk back over continuation
	// bytes (10xxxxxx) until the cut lands on a code-point boundary.
	while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut--;
	return {
		value: bytes.subarray(0, cut).toString("utf8"),
		truncated: true,
		value_bytes: bytes.length,
	};
}
