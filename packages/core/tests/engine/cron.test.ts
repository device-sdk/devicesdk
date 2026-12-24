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

describe("CRON_TZ", () => {
	const at = (iso: string) => Date.parse(iso);
	const next = (expr: string, after: string) =>
		new Date(nextCronTime(expr, at(after))).toISOString();
	const LISBON = "CRON_TZ=Europe/Lisbon";

	test("follows local time across summer and winter", () => {
		const expr = `${LISBON} 0 8 * * *`;
		expect(next(expr, "2027-01-10T00:00:00Z")).toBe("2027-01-10T08:00:00.000Z");
		expect(next(expr, "2027-07-10T00:00:00Z")).toBe("2027-07-10T07:00:00.000Z");
		// 28 March 2027 and 31 October 2027 are the change days.
		expect(next(expr, "2027-03-27T12:00:00Z")).toBe("2027-03-28T07:00:00.000Z");
		expect(next(expr, "2027-10-30T12:00:00Z")).toBe("2027-10-31T08:00:00.000Z");
	});

	test("day fields use the local date", () => {
		// Monday 00:30 in Tokyo is still Sunday in UTC.
		expect(next("CRON_TZ=Asia/Tokyo 30 0 * * 1", "2027-01-01T00:00:00Z")).toBe(
			"2027-01-03T15:30:00.000Z",
		);
		expect(
			next("CRON_TZ=Asia/Kathmandu 0 6 1 * *", "2027-01-15T00:00:00Z"),
		).toBe("2027-02-01T00:15:00.000Z");
	});

	test("a skipped time fires once, shifted", () => {
		const expr = `${LISBON} 30 1 * * *`;
		expect(next(expr, "2027-03-27T12:00:00Z")).toBe("2027-03-28T01:30:00.000Z");
		expect(next(expr, "2027-03-28T01:30:00Z")).toBe("2027-03-29T00:30:00.000Z");
	});

	test("a repeated time fires on its first occurrence only", () => {
		const expr = `${LISBON} 30 1 * * *`;
		expect(next(expr, "2027-10-30T12:00:00Z")).toBe("2027-10-31T00:30:00.000Z");
		expect(next(expr, "2027-10-31T00:30:00Z")).toBe("2027-11-01T01:30:00.000Z");
		// Armed between the two occurrences: the first one is gone.
		expect(next(expr, "2027-10-31T00:45:00Z")).toBe("2027-11-01T01:30:00.000Z");
	});

	test("an interval keeps its pace through both changes", () => {
		for (const zone of [
			"Europe/Lisbon",
			"America/New_York",
			"Australia/Lord_Howe", // 30-minute change
			"Asia/Kolkata",
		]) {
			for (const day of [
				"2027-03-14",
				"2027-03-28",
				"2027-04-04",
				"2027-10-03",
				"2027-10-31",
				"2027-11-07",
			]) {
				const start = at(`${day}T00:00:00Z`) - 86_400_000;
				let cursor = start;
				let fires = 0;
				while (cursor < start + 3 * 86_400_000) {
					const following = nextCronTime(
						`CRON_TZ=${zone} */10 * * * *`,
						cursor,
					);
					if (fires > 0) expect(following - cursor).toBe(600_000);
					cursor = following;
					fires++;
				}
			}
		}
	});

	test("matches UTC without a zone and rejects unknown zones", () => {
		const after = at("2027-05-05T05:05:05Z");
		for (const expr of ["*/7 3 * * 2", "0 0 1 * *", "15 */6 * * 1-5"]) {
			expect(nextCronTime(`CRON_TZ=UTC ${expr}`, after)).toBe(
				nextCronTime(expr, after),
			);
		}
		expect(() => nextCronTime("CRON_TZ=Mars/Base 0 0 * * *", after)).toThrow(
			/time zone/,
		);
		expect(() => nextCronTime("CRON_TZ=UTC 0 0 * *", after)).toThrow(
			/5 fields/,
		);
		expect(() => nextCronTime("CRON_TZ= 0 0 * * *", after)).toThrow();
	});
});
