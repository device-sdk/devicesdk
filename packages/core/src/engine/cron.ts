/**
 * Canonical cron parser and schedule resolver for the device engine.
 *
 * UTC, 5 fields (minute hour dom month dow), standard syntax:
 * `*`, `N`, `N-M`, `N-M/S`, `star/N`, comma lists, 7 = Sunday.
 * dom/dow use OR semantics when both are restricted.
 *
 * This module is pure: no I/O, no clock reads. Callers pass `now`.
 */

/** device_kv key under which the per-device cron schedule is persisted. */
export const CRON_STORAGE_KEY = "__internal:cron_schedules";

/**
 * setTimeout() delays above this would overflow the 32-bit timer used by the
 * runtime; longer delays are split into hops. Kept for adapter parity.
 */
export const MAX_TIMER_DELAY_MS = 2_147_000_000;

function assertInRange(
	start: number,
	end: number,
	min: number,
	max: number,
	part: string,
): void {
	if (Number.isNaN(start) || Number.isNaN(end)) {
		throw new Error(`Invalid cron range: ${part}`);
	}
	if (start < min || start > max || end < min || end > max) {
		throw new Error(
			`Cron range ${start}-${end} out of bounds [${min}, ${max}] in: ${part}`,
		);
	}
}

function parseCronField(field: string, min: number, max: number): number[] {
	if (field === "*") {
		return Array.from({ length: max - min + 1 }, (_, i) => i + min);
	}

	const values = new Set<number>();

	for (const part of field.split(",")) {
		if (part.includes("/")) {
			const [rangePart, stepStr] = part.split("/");
			const step = Number.parseInt(stepStr, 10);
			if (Number.isNaN(step) || step <= 0) {
				throw new Error(`Invalid cron step in: ${part}`);
			}
			let start = min;
			let end = max;
			if (rangePart !== "*") {
				const dashIdx = rangePart.indexOf("-");
				if (dashIdx !== -1) {
					start = Number.parseInt(rangePart.slice(0, dashIdx), 10);
					end = Number.parseInt(rangePart.slice(dashIdx + 1), 10);
				} else {
					start = Number.parseInt(rangePart, 10);
				}
			}
			assertInRange(start, end, min, max, part);
			for (let i = start; i <= end; i += step) values.add(i);
		} else if (part.includes("-")) {
			const dashIdx = part.indexOf("-");
			const start = Number.parseInt(part.slice(0, dashIdx), 10);
			const end = Number.parseInt(part.slice(dashIdx + 1), 10);
			assertInRange(start, end, min, max, part);
			for (let i = start; i <= end; i++) values.add(i);
		} else {
			const n = Number.parseInt(part, 10);
			if (Number.isNaN(n)) {
				throw new Error(`Invalid cron value: ${part}`);
			}
			if (n < min || n > max) {
				throw new Error(
					`Value ${n} out of range [${min}, ${max}] in cron field: ${part}`,
				);
			}
			values.add(n);
		}
	}

	const result = [...values]
		.filter((v) => v >= min && v <= max)
		.sort((a, b) => a - b);
	if (result.length === 0) {
		throw new Error(
			`Cron field "${field}" produces no valid values in range [${min}, ${max}]`,
		);
	}
	return result;
}

/**
 * Returns the next UTC timestamp (ms) at which the given cron expression fires,
 * strictly after `after`. Throws if no match is found within one year.
 */
export function nextCronTime(cronExpr: string, after: number): number {
	const parts = cronExpr.trim().split(/\s+/);
	if (parts.length !== 5) {
		throw new Error(`Cron expression must have 5 fields, got: "${cronExpr}"`);
	}

	const [minuteField, hourField, domField, monthField, dowField] = parts;

	const validMinutes = parseCronField(minuteField, 0, 59);
	const validHours = parseCronField(hourField, 0, 23);
	const validDoms = parseCronField(domField, 1, 31);
	const validMonths = parseCronField(monthField, 1, 12);
	const validDows = parseCronField(dowField, 0, 7)
		.map((d) => (d === 7 ? 0 : d))
		.filter((v, i, arr) => arr.indexOf(v) === i)
		.sort((a, b) => a - b);

	const domRestricted = domField !== "*";
	const dowRestricted = dowField !== "*";

	// Start from the next minute boundary after `after` (floor+1 so a
	// fractional-millisecond `after` just before a boundary resolves to it).
	let cursor = new Date((Math.floor(after / 60_000) + 1) * 60_000);
	cursor.setUTCSeconds(0, 0);

	const maxTime = after + 366 * 24 * 60 * 60 * 1_000;

	while (cursor.getTime() <= maxTime) {
		const month = cursor.getUTCMonth() + 1;

		if (!validMonths.includes(month)) {
			cursor = new Date(
				Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1),
			);
			continue;
		}

		const dom = cursor.getUTCDate();
		const dow = cursor.getUTCDay();

		const domMatch = validDoms.includes(dom);
		const dowMatch = validDows.includes(dow);
		const dayMatch =
			domRestricted && dowRestricted
				? domMatch || dowMatch
				: domRestricted
					? domMatch
					: dowRestricted
						? dowMatch
						: true;

		if (!dayMatch) {
			cursor = new Date(
				Date.UTC(
					cursor.getUTCFullYear(),
					cursor.getUTCMonth(),
					cursor.getUTCDate() + 1,
				),
			);
			continue;
		}

		const hour = cursor.getUTCHours();
		if (!validHours.includes(hour)) {
			const nextHour = validHours.find((h) => h > hour);
			if (nextHour === undefined) {
				cursor = new Date(
					Date.UTC(
						cursor.getUTCFullYear(),
						cursor.getUTCMonth(),
						cursor.getUTCDate() + 1,
					),
				);
			} else {
				cursor = new Date(
					Date.UTC(
						cursor.getUTCFullYear(),
						cursor.getUTCMonth(),
						cursor.getUTCDate(),
						nextHour,
					),
				);
			}
			continue;
		}

		const minute = cursor.getUTCMinutes();
		if (!validMinutes.includes(minute)) {
			const nextMinute = validMinutes.find((m) => m > minute);
			if (nextMinute === undefined) {
				cursor = new Date(
					Date.UTC(
						cursor.getUTCFullYear(),
						cursor.getUTCMonth(),
						cursor.getUTCDate(),
						cursor.getUTCHours() + 1,
					),
				);
			} else {
				cursor = new Date(
					Date.UTC(
						cursor.getUTCFullYear(),
						cursor.getUTCMonth(),
						cursor.getUTCDate(),
						cursor.getUTCHours(),
						nextMinute,
					),
				);
			}
			continue;
		}

		return cursor.getTime();
	}

	throw new Error(
		`No valid fire time found within 1 year for cron: "${cronExpr}"`,
	);
}

/** True when `expr` is a syntactically valid 5-field cron expression. */
export function isValidCronExpression(expr: string): boolean {
	try {
		nextCronTime(expr, 0);
		return true;
	} catch {
		return false;
	}
}

export interface CronScheduleEntry {
	cron: string;
	nextFireAt: number;
}

export type CronStorage = Record<string, CronScheduleEntry>;

/** Returns the earliest nextFireAt across all schedules. */
export function earliestFireTime(schedules: CronStorage): number {
	return Object.values(schedules).reduce(
		(min, s) => Math.min(min, s.nextFireAt),
		Number.POSITIVE_INFINITY,
	);
}

export interface CronDispatchResult {
	/** Names of crons that are due to fire (nextFireAt <= now). */
	due: string[];
	/** Updated schedule with advanced nextFireAt values for all due crons. */
	updated: CronStorage;
	/** Cron names dropped because their expression is invalid. */
	invalid: string[];
}

/**
 * Given the stored schedule, the script's current cron definitions and `now`,
 * returns which crons are due, the schedule after advancing them, and the
 * names whose expression could not be parsed.
 *
 * Invalid expressions are isolated: they are logged/dropped by the caller and
 * never prevent other crons from firing. Missed slots are not replayed.
 */
export function resolveDueCrons(
	stored: CronStorage,
	currentCrons: Record<string, string>,
	now: number,
	computeNext: (expr: string, after: number) => number = nextCronTime,
): CronDispatchResult {
	const schedule: CronStorage = { ...stored };
	const invalid: string[] = [];

	for (const name of Object.keys(schedule)) {
		if (!(name in currentCrons)) delete schedule[name];
	}

	for (const [name, expr] of Object.entries(currentCrons)) {
		if (!(name in schedule) || schedule[name].cron !== expr) {
			try {
				schedule[name] = { cron: expr, nextFireAt: computeNext(expr, now) };
			} catch {
				delete schedule[name];
				invalid.push(name);
			}
		}
	}

	const due: string[] = [];
	for (const [name, entry] of Object.entries(schedule)) {
		if (entry.nextFireAt > now) continue;
		try {
			schedule[name] = {
				...entry,
				nextFireAt: computeNext(entry.cron, now),
			};
			due.push(name);
		} catch {
			delete schedule[name];
			invalid.push(name);
		}
	}

	return { due, updated: schedule, invalid };
}
