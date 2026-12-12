import { describe, expect, test } from "bun:test";
import { nextCronTime as harnessNextCronTime } from "@devicesdk/core/harness";
import { nextCronTime as serverNextCronTime } from "@devicesdk/device-engine";

/**
 * The server and the published harness now consume the same engine parser;
 * this pins the package subpath used by each to identical behaviour.
 */
describe("cron parser parity (core harness vs device-engine)", () => {
	const expressions = [
		"* * * * *",
		"*/5 * * * *",
		"0 * * * *",
		"0 9-17 * * *",
		"10,20 * * * *",
		"0 0 13 * 4",
		"*/15 1-5 * * 1-5",
		"0 0 1 1 *",
	];
	const after = Date.UTC(2026, 0, 1, 0, 0, 0);

	test("returns the same next UTC fire time", () => {
		for (const expression of expressions) {
			expect(harnessNextCronTime(expression, after)).toBe(
				serverNextCronTime(expression, after),
			);
		}
	});

	test("rejects the same malformed expressions", () => {
		for (const expression of [
			"60 * * * *",
			"* * * *",
			"*/0 * * * *",
			"x * * * *",
		]) {
			expect(() => harnessNextCronTime(expression, after)).toThrow();
			expect(() => serverNextCronTime(expression, after)).toThrow();
		}
	});
});
