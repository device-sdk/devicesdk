/**
 * Minimal cron expression parser for the headless harness.
 *
 * This is a dependency-free copy of `apps/server/src/runtime/cronParser.ts`.
 * The harness lives in `@devicesdk/core`, which must run in both Bun and Node
 * without importing the server, so the parser is duplicated instead of shared.
 * Keep the two in sync: the CLI uses the harness to predict what the server's
 * session scheduler will do (UTC, 5-field, dom/dow OR semantics).
 *
 * Supports: `*`, `N`, step (`star/N`), `N-M`, `N,M,...`, `N-M/S`.
 */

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
			const step = parseInt(stepStr, 10);
			if (Number.isNaN(step) || step <= 0) {
				throw new Error(`Invalid cron step in: ${part}`);
			}
			let start = min;
			let end = max;
			if (rangePart !== "*") {
				const dashIdx = rangePart.indexOf("-");
				if (dashIdx !== -1) {
					start = parseInt(rangePart.slice(0, dashIdx), 10);
					end = parseInt(rangePart.slice(dashIdx + 1), 10);
				} else {
					start = parseInt(rangePart, 10);
				}
			}
			assertInRange(start, end, min, max, part);
			for (let i = start; i <= end; i += step) {
				values.add(i);
			}
		} else if (part.includes("-")) {
			const dashIdx = part.indexOf("-");
			const start = parseInt(part.slice(0, dashIdx), 10);
			const end = parseInt(part.slice(dashIdx + 1), 10);
			assertInRange(start, end, min, max, part);
			for (let i = start; i <= end; i++) {
				values.add(i);
			}
		} else {
			const n = parseInt(part, 10);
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

	// Start from the next minute boundary after `after` (see the server parser
	// for why floor+1 rather than ceil).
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
