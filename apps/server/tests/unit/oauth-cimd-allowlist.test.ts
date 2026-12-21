import { describe, expect, test } from "bun:test";
import {
	isHostAllowedByPolicy,
	parseCimdAllowedHosts,
} from "../../src/oauth/cimd/allowlist";

describe("cimd allowlist", () => {
	test("exact hosts match only themselves (normalized lowercase + IDNA)", () => {
		const list = parseCimdAllowedHosts("Exact.Example.test, bücher.example");
		expect(isHostAllowedByPolicy(list, "exact.example.test")).toBe(true);
		expect(isHostAllowedByPolicy(list, "sub.exact.example.test")).toBe(false);
		expect(isHostAllowedByPolicy(list, "xn--bcher-kva.example")).toBe(true);
		expect(isHostAllowedByPolicy(list, "BÜCHER.example")).toBe(true);
	});

	test("*.suffix matches real subdomains but not the apex or badexample.com", () => {
		const list = parseCimdAllowedHosts("*.example.com");
		expect(isHostAllowedByPolicy(list, "example.com")).toBe(false);
		expect(isHostAllowedByPolicy(list, "sub.example.com")).toBe(true);
		expect(isHostAllowedByPolicy(list, "a.b.example.com")).toBe(true);
		expect(isHostAllowedByPolicy(list, "badexample.com")).toBe(false);
		expect(isHostAllowedByPolicy(list, "notexample.com")).toBe(false);
		expect(isHostAllowedByPolicy(list, "example.com.evil.test")).toBe(false);
		expect(isHostAllowedByPolicy(list, "sub.badexample.com")).toBe(false);
	});

	test("* explicitly allows every hostname", () => {
		const list = parseCimdAllowedHosts("*");
		expect(isHostAllowedByPolicy(list, "anything.example.test")).toBe(true);
		expect(isHostAllowedByPolicy(list, "client.example.test")).toBe(true);
	});

	test("wildcard apex rules use IDNA normalized suffix", () => {
		const list = parseCimdAllowedHosts("*.bücher.example");
		expect(isHostAllowedByPolicy(list, "shop.xn--bcher-kva.example")).toBe(
			true,
		);
		expect(isHostAllowedByPolicy(list, "xn--bcher-kva.example")).toBe(false);
	});

	test("empty input yields an empty list", () => {
		expect(parseCimdAllowedHosts(undefined)).toEqual([]);
		expect(parseCimdAllowedHosts("   ,  ")).toEqual([]);
	});

	test("rejects malformed entries at boot", () => {
		for (const raw of [
			"*.",
			"**.example.com",
			"*foo.example.com",
			"foo.*.example.com",
			"https://example.com",
			"example.com:443",
			"example.com/path",
			"127.0.0.1",
			"[::1]",
			"bad host.example.com",
			"example..com",
			".example.com",
			"example.com.",
		]) {
			expect(() => parseCimdAllowedHosts(raw)).toThrow(
				/Invalid OAUTH_CIMD_ALLOWED_HOSTS/,
			);
		}
	});
});
