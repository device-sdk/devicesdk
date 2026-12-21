import { describe, expect, test } from "bun:test";
import {
	isCimdClientIdCandidate,
	parseCimdClientId,
} from "../../src/oauth/cimd/clientId";

describe("cimd client_id parser", () => {
	test("accepts an https URL with a non-root path and keeps the raw string", () => {
		const raw = "https://Client.Example.test/oauth/client-metadata.json";
		const parsed = parseCimdClientId(raw);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.value.raw).toBe(raw);
		expect(parsed.value.hostnameAscii).toBe("client.example.test");
		expect(parsed.value.policyHostname).toBe("client.example.test");
		expect(parsed.value.requestPath).toBe("/oauth/client-metadata.json");
	});

	test("accepts explicit default port 443 and rejects other ports", () => {
		const ok = parseCimdClientId(
			"https://client.example.test:443/metadata.json",
		);
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.value.raw).toBe(
				"https://client.example.test:443/metadata.json",
			);
		}
		for (const port of ["8443", "80", "0443", ""]) {
			expect(
				parseCimdClientId(`https://client.example.test:${port}/metadata.json`)
					.ok,
			).toBe(false);
		}
	});

	test("normalizes IDNA only for the policy hostname, not raw", () => {
		const raw = "https://BÜCHER.example/oauth/client";
		const parsed = parseCimdClientId(raw);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.value.raw).toBe(raw);
		expect(parsed.value.hostnameAscii).toBe("xn--bcher-kva.example");
		expect(parsed.value.policyHostname).toBe("xn--bcher-kva.example");
	});

	test("rejects non-https and uppercase scheme (raw, literal checks)", () => {
		for (const raw of [
			"http://client.example.test/metadata.json",
			"HTTPS://client.example.test/metadata.json",
			"https:/client.example.test/metadata.json",
			"https:client.example.test/metadata.json",
		]) {
			expect(parseCimdClientId(raw).ok).toBe(false);
		}
	});

	test("rejects userinfo, fragment and query", () => {
		expect(
			parseCimdClientId("https://user@client.example.test/meta.json").ok,
		).toBe(false);
		expect(
			parseCimdClientId("https://user:pass@client.example.test/meta.json").ok,
		).toBe(false);
		expect(
			parseCimdClientId("https://client.example.test/meta.json#frag").ok,
		).toBe(false);
		expect(
			parseCimdClientId("https://client.example.test/meta.json?x=1").ok,
		).toBe(false);
	});

	test("rejects root/missing/empty paths and dot segments", () => {
		for (const raw of [
			"https://client.example.test",
			"https://client.example.test/",
			"https://client.example.test//",
			"https://client.example.test/.",
			"https://client.example.test/..",
			"https://client.example.test/a/../b",
			"https://client.example.test/a/./b",
			"https://client.example.test/%2e",
			"https://client.example.test/a/%2e%2e/b",
			"https://client.example.test/%2E%2E",
		]) {
			expect({ raw, ok: parseCimdClientId(raw).ok }).toEqual({
				raw,
				ok: false,
			});
		}
	});

	test("rejects literal IPs including shorthand IPv4 and IPv6", () => {
		for (const raw of [
			"https://127.0.0.1/meta.json",
			"https://8.8.8.8/meta.json",
			"https://127.1/meta.json",
			"https://2130706433/meta.json",
			"https://0x7f000001/meta.json",
			"https://[::1]/meta.json",
			"https://[2606:4700:4700::1111]/meta.json",
		]) {
			const parsed = parseCimdClientId(raw);
			expect({ raw, ok: parsed.ok }).toEqual({ raw, ok: false });
		}
	});

	test("rejects whitespace, control characters and backslashes", () => {
		for (const raw of [
			" https://client.example.test/meta.json",
			"https://client.example.test/meta.json ",
			"https://client.example.test/meta.json\n",
			"https://client.example.test\\meta.json",
			"https://client.example.test/a b",
		]) {
			expect(parseCimdClientId(raw).ok).toBe(false);
		}
	});

	test("candidate detection treats any https: form as CIMD (no DCR fallback)", () => {
		expect(isCimdClientIdCandidate("https://client.example.test/meta")).toBe(
			true,
		);
		expect(isCimdClientIdCandidate("HTTPS://client.example.test/meta")).toBe(
			true,
		);
		expect(isCimdClientIdCandidate("https:oops")).toBe(true);
		expect(
			isCimdClientIdCandidate("00000000-0000-0000-0000-000000000000"),
		).toBe(false);
	});
});
