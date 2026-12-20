import { describe, expect, test } from "bun:test";
import { isMetricsAuthorized } from "../../src/foundation/prometheus";

describe("Prometheus metrics bearer auth", () => {
	const token = "metrics-secret-token";

	test("accepts only the exact bearer token (case-insensitive scheme)", () => {
		expect(isMetricsAuthorized(`Bearer ${token}`, token)).toBe(true);
		expect(isMetricsAuthorized(`bearer ${token}`, token)).toBe(true);
	});

	test("rejects missing, malformed, empty and wrong tokens", () => {
		expect(isMetricsAuthorized(undefined, token)).toBe(false);
		expect(isMetricsAuthorized("", token)).toBe(false);
		expect(isMetricsAuthorized(token, token)).toBe(false);
		expect(isMetricsAuthorized(`Basic ${token}`, token)).toBe(false);
		expect(isMetricsAuthorized("Bearer ", token)).toBe(false);
		expect(isMetricsAuthorized("Bearer wrong", token)).toBe(false);
		expect(isMetricsAuthorized(`Bearer ${token}x`, token)).toBe(false);
		expect(isMetricsAuthorized(`Bearer ${token.slice(0, -1)}`, token)).toBe(
			false,
		);
	});
});
