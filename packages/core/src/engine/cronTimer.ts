import { MAX_TIMER_DELAY_MS } from "./cron.js";

/**
 * Minimum delay before retrying a cron whose next fire time is already in the
 * past (or equal to now). Prevents a 0 ms timer spin while a replacement
 * socket handshakes or a connection gate is closed.
 */
export const CRON_REARM_FLOOR_MS = 1_000;

/** One timer handles the 32-bit setTimeout ceiling by re-arming in hops. */
export function cronTimerDelay(target: number, now: number): number {
	return Math.min(Math.max(target - now, 0), MAX_TIMER_DELAY_MS);
}

/**
 * Converts a schedule's next fire time into a safe timer target: a null or
 * past/equal time is floored to `now + CRON_REARM_FLOOR_MS`.
 */
export function cronRearmTarget(next: number | null, now: number): number {
	return next !== null && next > now ? next : now + CRON_REARM_FLOOR_MS;
}

export interface CronTimerHandle {
	/** Cancels any pending timer or long-delay hop. */
	cancel(): void;
}

export interface ArmCronTimerOptions {
	/** Next fire time (epoch ms), or null when there is no schedule. */
	next: number | null;
	onFire: () => void | Promise<void>;
	onError?: (error: unknown) => void;
	now?: () => number;
}

/**
 * Adapter helper for the engine's alarm contract: schedule a timer for
 * `next` with the same 32-bit cap and past-time floor as the server adapter.
 * Callbacks that fire before a long target is reached re-arm in hops; callers
 * re-arm after `onFire` resolves by calling this helper again with the new
 * `nextCronFireAt()`.
 */
export function armCronTimer(
	options: ArmCronTimerOptions,
): CronTimerHandle | null {
	if (options.next === null) return null;
	const now = options.now ?? Date.now;
	const target = cronRearmTarget(options.next, now());
	let cancelled = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const schedule = (): void => {
		if (cancelled) return;
		const delay = cronTimerDelay(target, now());
		timer = setTimeout(() => {
			timer = null;
			if (cancelled) return;
			if (now() < target) {
				// Target beyond the 32-bit timer ceiling: hop and wait again.
				schedule();
				return;
			}
			try {
				const result = options.onFire();
				if (
					result !== undefined &&
					typeof (result as PromiseLike<void>).then === "function"
				) {
					Promise.resolve(result).catch((error) => options.onError?.(error));
				}
			} catch (error) {
				options.onError?.(error);
			}
		}, delay);
		(timer as unknown as { unref?: () => void }).unref?.();
	};

	schedule();
	return {
		cancel(): void {
			cancelled = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
		},
	};
}
