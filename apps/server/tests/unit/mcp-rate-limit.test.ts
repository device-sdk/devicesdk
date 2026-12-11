import { describe, expect, test } from "bun:test";
import { loadConfig } from "../../src/config";
import {
	consumeRateLimit,
	MCP_RATE_LIMIT_WINDOW_MS,
	rateLimitIdentity,
} from "../../src/mcp/rateLimit";

const LIMITS = {
	requestsPerMinute: 10,
	readPerMinute: 2,
	writePerMinute: 1,
	hardwarePerMinute: 1,
	adminPerMinute: 1,
};

const T0 = 1_700_000_000_000;

/** One identity per test so the module-level window map never bleeds over. */
function identity(): string {
	return `token:${crypto.randomUUID()}`;
}

describe("MCP rate limiter", () => {
	test("allows up to the limit, then refuses with the seconds left", () => {
		const key = identity();
		expect(consumeRateLimit(key, "read", LIMITS, T0)).toEqual({
			ok: true,
			retryAfterSeconds: 0,
		});
		expect(consumeRateLimit(key, "read", LIMITS, T0 + 1000).ok).toBe(true);

		const refused = consumeRateLimit(key, "read", LIMITS, T0 + 30_000);
		expect(refused.ok).toBe(false);
		expect(refused.retryAfterSeconds).toBe(30);

		// The window is fixed: once it resets the budget is fresh again.
		expect(
			consumeRateLimit(key, "read", LIMITS, T0 + MCP_RATE_LIMIT_WINDOW_MS).ok,
		).toBe(true);
	});

	test("admin tools get their own, lower bucket", () => {
		const key = identity();
		expect(consumeRateLimit(key, "admin", LIMITS, T0).ok).toBe(true);
		expect(consumeRateLimit(key, "admin", LIMITS, T0).ok).toBe(false);
		// Write tools are unaffected by an exhausted admin budget.
		expect(consumeRateLimit(key, "write", LIMITS, T0).ok).toBe(true);
	});

	test("buckets are per class and per identity", () => {
		const a = identity();
		const b = identity();
		expect(consumeRateLimit(a, "write", LIMITS, T0).ok).toBe(true);
		// Same identity, different class: independent.
		expect(consumeRateLimit(a, "read", LIMITS, T0).ok).toBe(true);
		// Same class, different identity: independent.
		expect(consumeRateLimit(b, "write", LIMITS, T0).ok).toBe(true);

		expect(consumeRateLimit(a, "write", LIMITS, T0).ok).toBe(false);
		expect(consumeRateLimit(b, "write", LIMITS, T0).ok).toBe(false);
	});

	test("expired windows are swept and a stale key starts fresh", () => {
		const stale = identity();
		consumeRateLimit(stale, "read", LIMITS, T0);
		consumeRateLimit(stale, "read", LIMITS, T0);
		expect(consumeRateLimit(stale, "read", LIMITS, T0).ok).toBe(false);

		// A new identity after two windows triggers the periodic sweep; the
		// stale window is gone and its owner is allowed again.
		const fresh = identity();
		consumeRateLimit(fresh, "read", LIMITS, T0 + MCP_RATE_LIMIT_WINDOW_MS * 2);
		expect(
			consumeRateLimit(stale, "read", LIMITS, T0 + MCP_RATE_LIMIT_WINDOW_MS * 2)
				.ok,
		).toBe(true);
	});

	test("the hard cap is enforced at insertion, evicting the oldest first", () => {
		const MAX_WINDOWS = 20_000;
		const oldest = identity();
		// Exhaust the oldest identity's budget (2 reads per minute).
		consumeRateLimit(oldest, "read", LIMITS, T0);
		consumeRateLimit(oldest, "read", LIMITS, T0);
		expect(consumeRateLimit(oldest, "read", LIMITS, T0).ok).toBe(false);

		// Fill the map to the cap with fresh identities.
		for (let i = 0; i < MAX_WINDOWS - 1; i++) {
			consumeRateLimit(identity(), "read", LIMITS, T0);
		}
		// Inserting at the cap evicts the oldest window (the exhausted one),
		// so that identity starts a fresh budget instead of the map growing.
		consumeRateLimit(identity(), "read", LIMITS, T0);
		expect(consumeRateLimit(oldest, "read", LIMITS, T0).ok).toBe(true);
	});

	test("a limit of 0 disables the bucket", () => {
		const key = identity();
		const unlimited = { ...LIMITS, readPerMinute: 0 };
		for (let i = 0; i < 50; i++) {
			expect(consumeRateLimit(key, "read", unlimited, T0).ok).toBe(true);
		}
	});

	test("identity prefers the token row over the account", () => {
		expect(rateLimitIdentity({ tokenId: "tok-1" }, "user-1")).toBe(
			"token:tok-1",
		);
		expect(rateLimitIdentity({}, "user-1")).toBe("user:user-1");
	});

	test("MCP_RATE_LIMIT_* env vars configure the buckets and reject junk", () => {
		const defaults = loadConfig({}).mcpRateLimits;
		expect(defaults).toEqual({
			requestsPerMinute: 240,
			readPerMinute: 120,
			writePerMinute: 30,
			hardwarePerMinute: 20,
			adminPerMinute: 10,
		});

		const custom = loadConfig({
			MCP_RATE_LIMIT_REQUESTS_PER_MIN: "1000",
			MCP_RATE_LIMIT_READ_PER_MIN: "0",
			MCP_RATE_LIMIT_WRITE_PER_MIN: "5",
			MCP_RATE_LIMIT_HARDWARE_PER_MIN: "2",
			MCP_RATE_LIMIT_ADMIN_PER_MIN: "1",
		}).mcpRateLimits;
		expect(custom).toEqual({
			requestsPerMinute: 1000,
			readPerMinute: 0,
			writePerMinute: 5,
			hardwarePerMinute: 2,
			adminPerMinute: 1,
		});

		expect(() => loadConfig({ MCP_RATE_LIMIT_READ_PER_MIN: "-1" })).toThrow(
			/Invalid MCP_RATE_LIMIT_READ_PER_MIN/,
		);
		expect(() => loadConfig({ MCP_RATE_LIMIT_READ_PER_MIN: "abc" })).toThrow(
			/Invalid MCP_RATE_LIMIT_READ_PER_MIN/,
		);
	});
});
