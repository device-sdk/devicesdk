import { describe, expect, test } from "vitest";
import { MemoryKv } from "../../src/harness/kv";

describe("MemoryKv.seed", () => {
	test("applies the same limits as put", () => {
		const kv = new MemoryKv();
		kv.seed({ ok: { a: 1 } });
		expect(kv.snapshot()).toEqual({ ok: { a: 1 } });
		expect(() => kv.seed({ ["k".repeat(129)]: 1 })).toThrow(/128 characters/);
		expect(() => kv.seed({ big: "x".repeat(65 * 1024) })).toThrow(
			/64 KiB|65536/,
		);
		expect(() => kv.seed({ "__internal:x": 1 })).toThrow(/reserved/);
	});
});
