import { describe, expect, test } from "bun:test";
import { KV_INSPECTOR_MAX_VALUE_BYTES } from "../../src/foundation/consts";
import {
	decodeKvCursor,
	encodeKvCursor,
	truncateKvValue,
} from "../../src/foundation/kvInspector";

describe("KV inspector cursor", () => {
	test("round-trips arbitrary keys canonically", () => {
		for (const key of ["alpha", "a/b key", "unicode-ção", "prefix:*?_"]) {
			const cursor = encodeKvCursor(key);
			expect(cursor.startsWith("kv1.")).toBe(true);
			expect(decodeKvCursor(cursor)).toBe(key);
		}
	});

	test("rejects malformed, forged and oversized cursors", () => {
		expect(decodeKvCursor("not-a-cursor")).toBeNull();
		expect(decodeKvCursor("kv1.")).toBeNull();
		expect(decodeKvCursor("kv1.!!!")).toBeNull();
		expect(decodeKvCursor("kv1.A")).toBeNull();
		expect(decodeKvCursor(encodeKvCursor("k"))).toBe("k");
	});
});

describe("KV inspector value truncation", () => {
	test("keeps short and null values unchanged", () => {
		expect(truncateKvValue(null)).toEqual({
			value: null,
			truncated: false,
			value_bytes: 0,
		});
		expect(truncateKvValue('{"a":1}')).toEqual({
			value: '{"a":1}',
			truncated: false,
			value_bytes: 7,
		});
	});

	test("truncates by UTF-8 bytes without splitting a code point", () => {
		const long = `${"a".repeat(4_095)}é`;
		const result = truncateKvValue(long);
		expect(result.truncated).toBe(true);
		expect(result.value).toBe("a".repeat(4_095));
		expect(result.value_bytes).toBe(4_097);
		expect(Buffer.byteLength(result.value ?? "", "utf8")).toBeLessThanOrEqual(
			KV_INSPECTOR_MAX_VALUE_BYTES,
		);
	});

	test("flags values exactly at the cap as not truncated", () => {
		const exact = "b".repeat(KV_INSPECTOR_MAX_VALUE_BYTES);
		const result = truncateKvValue(exact);
		expect(result).toEqual({
			value: exact,
			truncated: false,
			value_bytes: KV_INSPECTOR_MAX_VALUE_BYTES,
		});
	});
});
