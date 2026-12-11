import { describe, expect, test } from "vitest";
import { isValidCronExpression, nextCronTime } from "../../src/harness/cron";

const base = Date.UTC(2026, 0, 1, 0, 0, 0); // 2026-01-01T00:00:00Z (Thursday)

describe("nextCronTime", () => {
	test("matches the next minute boundary", () => {
		expect(nextCronTime("* * * * *", base)).toBe(base + 60_000);
		expect(nextCronTime("*/5 * * * *", base)).toBe(base + 5 * 60_000);
	});

	test("supports ranges, lists and range steps", () => {
		expect(nextCronTime("10,20 * * * *", base)).toBe(base + 10 * 60_000);
		expect(nextCronTime("0 9-17 * * *", base)).toBe(base + 9 * 3_600_000);
		expect(nextCronTime("0 0 * * 4", base)).toBe(
			Date.UTC(2026, 0, 1, 0, 0, 0) + 7 * 24 * 3_600_000,
		);
	});

	test("uses OR semantics when day-of-month and day-of-week are both set", () => {
		// 2026-01-01 is Thursday (dow=4). Strictly after 00:00 the next match
		// is next Thursday (Jan 8), not the same day.
		expect(nextCronTime("0 0 13 * 4", base)).toBe(base + 7 * 24 * 3_600_000);
	});

	test("rejects malformed expressions", () => {
		expect(() => nextCronTime("60 * * * *", base)).toThrow(/out of range/);
		expect(() => nextCronTime("* * * *", base)).toThrow(/5 fields/);
		expect(() => nextCronTime("*/0 * * * *", base)).toThrow(/step/);
	});

	test("isValidCronExpression mirrors the parser", () => {
		expect(isValidCronExpression("*/15 * * * *")).toBe(true);
		expect(isValidCronExpression("nope")).toBe(false);
	});
});
