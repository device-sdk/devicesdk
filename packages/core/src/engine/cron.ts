/**
 * Canonical cron parser and schedule resolver for the device engine.
 *
 * 5 fields (minute hour dom month dow), standard syntax:
 * `*`, `N`, `N-M`, `N-M/S`, `star/N`, comma lists, 7 = Sunday.
 * dom/dow use OR semantics when both are restricted.
 *
 * Times are UTC unless the expression starts with `CRON_TZ=<IANA zone>`, e.g.
 * `CRON_TZ=Europe/Lisbon 0 8 * * *`.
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

const TZ_PREFIX = "CRON_TZ=";
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
	let formatter = zoneFormatters.get(timeZone);
	if (!formatter) {
		try {
			formatter = new Intl.DateTimeFormat("en-US", {
				timeZone,
				hourCycle: "h23",
				year: "numeric",
				month: "numeric",
				day: "numeric",
				hour: "numeric",
				minute: "numeric",
				second: "numeric",
			});
		} catch {
			throw new Error(`Unknown time zone in cron expression: "${timeZone}"`);
		}
		zoneFormatters.set(timeZone, formatter);
	}
	return formatter;
}

/** Local time minus UTC, in ms, in effect in `timeZone` at `instant`. */
function zoneOffset(timeZone: string, instant: number): number {
	const part: Record<string, number> = {};
	for (const { type, value } of zoneFormatter(timeZone).formatToParts(
		instant,
	)) {
		part[type] = Number(value);
	}
	const wall = Date.UTC(
		part.year,
		part.month - 1,
		part.day,
		part.hour,
		part.minute,
		part.second,
	);
	return wall - Math.floor(instant / 1000) * 1000;
}

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Next fire time for an expression in a time zone. The field search runs on
 * wall-clock time (a timestamp whose UTC fields read as local time) and the
 * result is mapped back to an instant. Around a DST change this follows the
 * usual cron rules:
 *  - a time skipped by the change fires once, shifted by the skipped amount;
 *  - a time that happens twice fires the first time only, unless the hour field
 *    starts with `*`: an interval like `star/5 * * * *` keeps its pace.
 */
function nextZonedTime(
	fields: string[],
	timeZone: string,
	after: number,
	cronExpr: string,
): number {
	const interval = fields[1].startsWith("*");
	let wall = after + zoneOffset(timeZone, after);
	for (;;) {
		wall = nextWallTime(fields, wall, cronExpr);
		// The offsets around the candidate; they differ only near a change.
		const before = zoneOffset(timeZone, wall - DAY_MS);
		const later = zoneOffset(timeZone, wall + DAY_MS);
		// With the earlier offset a skipped time lands just after the gap and a
		// repeated time on its first occurrence. A normal time after the change
		// only round-trips with the later offset.
		const early = wall - before;
		const isEarly = zoneOffset(timeZone, early) === before;
		const late = wall - later;
		const isLate = zoneOffset(timeZone, late) === later;
		const instant = isEarly || !isLate ? early : late;

		if (interval) {
			const repeated = nextInRepeatedHour(fields, timeZone, after, instant);
			if (repeated !== null) return repeated;
			if (instant <= after && isLate && late > after) return late;
		}
		if (instant > after) return instant;
	}
}

/**
 * When the clock goes back between `after` and `candidate`, the hour repeats
 * and the wall-clock search jumped over the second pass. Returns the first
 * match inside it, or null.
 */
function nextInRepeatedHour(
	fields: string[],
	timeZone: string,
	after: number,
	candidate: number,
): number | null {
	const offset = zoneOffset(timeZone, candidate);
	if (candidate <= after || zoneOffset(timeZone, after) <= offset) return null;
	// Binary search the first minute with the new offset.
	let low = Math.floor(after / 60_000);
	let high = Math.floor(candidate / 60_000);
	while (high - low > 1) {
		const middle = Math.floor((low + high) / 2);
		if (zoneOffset(timeZone, middle * 60_000) === offset) high = middle;
		else low = middle;
	}
	const change = high * 60_000;
	const match =
		nextWallTime(fields, change + offset - 1, fields.join(" ")) - offset;
	return match < candidate ? match : null;
}

/**
 * Returns the next timestamp (ms) at which the given cron expression fires,
 * strictly after `after`. Throws if no match is found within one year.
 */
export function nextCronTime(cronExpr: string, after: number): number {
	const parts = cronExpr.trim().split(/\s+/);
	const timeZone = parts[0].startsWith(TZ_PREFIX)
		? parts.shift()?.slice(TZ_PREFIX.length)
		: undefined;
	if (parts.length !== 5) {
		throw new Error(`Cron expression must have 5 fields, got: "${cronExpr}"`);
	}
	return timeZone === undefined
		? nextWallTime(parts, after, cronExpr)
		: nextZonedTime(parts, timeZone, after, cronExpr);
}

/** The field search itself, on timestamps read through their UTC fields. */
function nextWallTime(
	parts: string[],
	after: number,
	cronExpr: string,
): number {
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
