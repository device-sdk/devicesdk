import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_TIMER_DELAY_MS } from "../../src/engine/cron.js";
import {
	armCronTimer,
	CRON_REARM_FLOOR_MS,
	cronRearmTarget,
	cronTimerDelay,
} from "../../src/engine/cronTimer.js";

const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);

describe("shared cron timer helper", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(BASE);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test("rearm target floors past or equal times and keeps future ones", () => {
		expect(cronRearmTarget(null, BASE)).toBe(BASE + CRON_REARM_FLOOR_MS);
		expect(cronRearmTarget(BASE - 5_000, BASE)).toBe(
			BASE + CRON_REARM_FLOOR_MS,
		);
		expect(cronRearmTarget(BASE, BASE)).toBe(BASE + CRON_REARM_FLOOR_MS);
		expect(cronRearmTarget(BASE + 60_000, BASE)).toBe(BASE + 60_000);
	});

	test("caps the timer delay at MAX_TIMER_DELAY_MS", () => {
		const target = BASE + MAX_TIMER_DELAY_MS + 60_000;
		expect(cronTimerDelay(target, BASE)).toBe(MAX_TIMER_DELAY_MS);
		expect(cronTimerDelay(BASE - 1, BASE)).toBe(0);
	});

	test("hops a schedule more than 24.8 days away until it is due", () => {
		const target = BASE + MAX_TIMER_DELAY_MS + 60_000;
		let fires = 0;
		const handle = armCronTimer({
			next: target,
			onFire: () => {
				fires++;
			},
		});
		expect(handle).not.toBeNull();

		vi.advanceTimersByTime(MAX_TIMER_DELAY_MS - 1);
		expect(fires).toBe(0);
		vi.advanceTimersByTime(1); // first hop elapsed, target is still 60s away
		expect(fires).toBe(0);
		vi.advanceTimersByTime(59_999);
		expect(fires).toBe(0);
		vi.advanceTimersByTime(1);
		expect(fires).toBe(1);
	});

	test("floors a nextFireAt in the past instead of spinning at 0 ms", () => {
		let fires = 0;
		armCronTimer({
			next: BASE - 60_000,
			onFire: () => {
				fires++;
			},
		});
		vi.advanceTimersByTime(CRON_REARM_FLOOR_MS - 1);
		expect(fires).toBe(0);
		vi.advanceTimersByTime(1);
		expect(fires).toBe(1);
	});

	test("a cancelled timer never fires or continues hopping", () => {
		const target = BASE + MAX_TIMER_DELAY_MS + 60_000;
		let fires = 0;
		const handle = armCronTimer({
			next: target,
			onFire: () => {
				fires++;
			},
		});
		vi.advanceTimersByTime(MAX_TIMER_DELAY_MS);
		handle?.cancel();
		vi.advanceTimersByTime(120_000);
		expect(fires).toBe(0);
	});
});
