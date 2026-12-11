import type { McpRateLimits } from "../config";
import type { RequestAuth } from "../foundation/scopes";
import type { ToolClass } from "./catalog";

/**
 * Per-credential MCP rate limiting (plans/016 F2.3).
 *
 * A runaway agent can generate tool calls faster than the server or a device
 * can answer. The limiter is an in-process fixed one-minute window per
 * credential and bucket: one bucket per tool class (`read`, `write`,
 * `hardware`, `admin` for credential lifecycle) plus one for every POST /mcp
 * request. Limits come from `MCP_RATE_LIMIT_*_PER_MIN` (0 disables a bucket);
 * defaults are 120/30/20/10 and 240 requests.
 *
 * Identity is the credential, not the IP: API/OAuth tokens are keyed by their
 * token row id, so rotating a token starts a fresh budget while a second
 * token from the same machine does not inherit the first one's usage.
 * Dashboard sessions (which have no token row) are keyed by user id, so one
 * noisy session cannot starve another token.
 *
 * Fixed windows are deliberate: this is a fairness/backpressure control for a
 * single-process self-hosted server, not billing. The window and the
 * Retry-After value are accurate to the second, which is what clients need.
 */

export const MCP_RATE_LIMIT_WINDOW_MS = 60_000;

export type RateLimitBucket = ToolClass | "requests";

export interface RateLimitDecision {
	ok: boolean;
	/** Seconds until the window resets; 0 when the call is allowed. */
	retryAfterSeconds: number;
}

const windows = new Map<string, { count: number; resetAt: number }>();

/** Upper bound on live buckets before the oldest are evicted. */
const MAX_WINDOWS = 20_000;
/** Earliest next expiry sweep; keeps cleanup off the request path. */
let nextSweepAt = 0;

/**
 * Cleanup runs only when a new bucket is created, never on a hit, so a request
 * never walks the whole map. Expired windows are dropped at most once per
 * window length; the hard cap is enforced on every insertion that would reach
 * it, not only on a sweep tick, so the map can never sit above MAX_WINDOWS
 * between sweeps. At the cap, expired entries go first; if none are expired,
 * the oldest (Map insertion order) are evicted.
 */
function ensureCapacity(now: number): void {
	if (windows.size >= MAX_WINDOWS) {
		for (const [key, entry] of windows) {
			if (entry.resetAt <= now) windows.delete(key);
		}
		while (windows.size >= MAX_WINDOWS) {
			const oldest = windows.keys().next().value;
			if (oldest === undefined) break;
			windows.delete(oldest);
		}
		nextSweepAt = now + MCP_RATE_LIMIT_WINDOW_MS;
		return;
	}
	if (now < nextSweepAt) return;
	nextSweepAt = now + MCP_RATE_LIMIT_WINDOW_MS;
	for (const [key, entry] of windows) {
		if (entry.resetAt <= now) windows.delete(key);
	}
}

/** Test-only: drop all windows so a suite starts from a clean slate. */
export function resetMcpRateLimitWindows(): void {
	windows.clear();
	nextSweepAt = 0;
}

/**
 * Identifier for the credential behind a request. `tokenId` is present for
 * API/OAuth/CLI tokens (see RequestAuth); sessions fall back to the user.
 */
export function rateLimitIdentity(
	auth: Pick<RequestAuth, "tokenId">,
	userId: string,
): string {
	return auth.tokenId ? `token:${auth.tokenId}` : `user:${userId}`;
}

function limitFor(bucket: RateLimitBucket, limits: McpRateLimits): number {
	switch (bucket) {
		case "requests":
			return limits.requestsPerMinute;
		case "read":
			return limits.readPerMinute;
		case "write":
			return limits.writePerMinute;
		case "hardware":
			return limits.hardwarePerMinute;
		case "admin":
			return limits.adminPerMinute;
	}
}

/**
 * Consumes one unit from `identity`'s `bucket`. Disabled buckets (`limit` 0)
 * never store a window and never throttle. `now` is injectable for tests.
 */
export function consumeRateLimit(
	identity: string,
	bucket: RateLimitBucket,
	limits: McpRateLimits,
	now: number = Date.now(),
): RateLimitDecision {
	const limit = limitFor(bucket, limits);
	if (limit === 0) return { ok: true, retryAfterSeconds: 0 };

	const key = `${identity}:${bucket}`;
	const entry = windows.get(key);

	if (!entry || entry.resetAt <= now) {
		ensureCapacity(now);
		windows.set(key, { count: 1, resetAt: now + MCP_RATE_LIMIT_WINDOW_MS });
	} else {
		entry.count++;
		if (entry.count > limit) {
			return {
				ok: false,
				retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
			};
		}
	}

	return { ok: true, retryAfterSeconds: 0 };
}

/** A limiter bound to one request's identity; passed into the tool layer. */
export type ToolRateLimiter = (bucket: ToolClass) => RateLimitDecision;

export function createToolRateLimiter(
	config: McpRateLimits,
	identity: string,
	now?: () => number,
): ToolRateLimiter {
	return (bucket) =>
		consumeRateLimit(identity, bucket, config, now ? now() : undefined);
}
