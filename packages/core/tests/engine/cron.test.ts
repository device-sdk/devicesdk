import { describe, expect, test } from "vitest";
import { nextCronTime } from "../../src/engine/cron.js";

const base = Date.UTC(2026, 0, 1, 0, 0, 0); // 2026-01-01T00:00:00Z (Thursday)

/**
 * Corpus duplicated from `apps/server/src/runtime/cronParser.ts` (the
 * production contract) including its parseInt quirks: "5x" is accepted as 5.
 * Engine and server must agree on every case.
 */
const PARITY: Array<[string, number, number | "ERR"]> = [
	["* * * * *", base, base + 60_000],
	["*/5 * * * *", base, base + 5 * 60_000],
	["10,20 * * * *", base, base + 10 * 60_000],
	["0 9-17 * * *", base, base + 9 * 3_600_000],
	["0 0 * * 4", base, base + 7 * 24 * 3_600_000],
	["0 0 13 * 4", base, base + 7 * 24 * 3_600_000],
	["5x * * * *", base, base + 5 * 60_000],
	["5x/2 * * * *", base, base + 5 * 60_000],
	["1-5/2 * * * *", base, base + 60_000],
	["0 0 1 1 *", base, Date.UTC(2027, 0, 1)],
	["59 23 31 12 *", base, Date.UTC(2026, 11, 31, 23, 59)],
	["0 0 * * 7", base, base + 3 * 24 * 3_600_000],
	["0 0 29 2 *", base, "ERR"],
];

describe("engine cron parser", () => {
	test.each(PARITY)("parity for %s", (expr, after, expected) => {
		if (expected === "ERR") {
			expect(() => nextCronTime(expr, after)).toThrow(/No valid fire time/);
		} else {
			expect(nextCronTime(expr, after)).toBe(expected);
		}
	});

	test("rejects malformed expressions and bad ranges", () => {
		expect(() => nextCronTime("60 * * * *", base)).toThrow(/out of range/);
		expect(() => nextCronTime("* * * *", base)).toThrow(/5 fields/);
		expect(() => nextCronTime("*/0 * * * *", base)).toThrow(/step/);
		expect(() => nextCronTime("1-999999999 * * * *", base)).toThrow(
			/out of bounds/,
		);
	});
});
