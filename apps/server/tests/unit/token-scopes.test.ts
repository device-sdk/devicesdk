import { describe, expect, test } from "bun:test";
import {
	API_TOKEN_GRANTABLE_SCOPES,
	DEFAULT_API_TOKEN_SCOPES,
	DEFAULT_OAUTH_SCOPES,
	formatScopeListForWire,
	hasScope,
	isOauthScope,
	isScope,
	normalizeScopes,
	parseScopeList,
	scopeHint,
	serializeScopes,
} from "../../src/foundation/scopes";

describe("scopes: parsing and serialization", () => {
	test("parses comma and space separated values", () => {
		expect(parseScopeList("read,write")).toEqual(["read", "write"]);
		expect(parseScopeList("write read hardware")).toEqual([
			"read",
			"write",
			"hardware",
		]);
	});

	test("drops unknown values and empty input", () => {
		expect(parseScopeList("read,superuser")).toEqual(["read"]);
		expect(parseScopeList("")).toEqual([]);
		expect(parseScopeList(null)).toEqual([]);
		expect(parseScopeList(undefined)).toEqual([]);
	});

	test("admin collapses to itself and canonical order is stable", () => {
		expect(normalizeScopes(["write", "read"])).toEqual(["read", "write"]);
		expect(normalizeScopes(["hardware", "admin", "read"])).toEqual(["admin"]);
		expect(serializeScopes(["write", "read"])).toBe("read,write");
		expect(serializeScopes(["hardware", "admin"])).toBe("admin");
	});

	test("wire format is space-delimited (RFC 6749)", () => {
		expect(formatScopeListForWire(["admin"])).toBe("admin");
		expect(formatScopeListForWire(["write", "read"])).toBe("read write");
	});
});

describe("scopes: checks", () => {
	test("admin satisfies every required scope", () => {
		expect(hasScope(["admin"], "read")).toBe(true);
		expect(hasScope(["admin"], "hardware")).toBe(true);
		expect(hasScope(["admin"], "admin")).toBe(true);
	});

	test("non-admin sets only satisfy what they hold", () => {
		expect(hasScope(["read"], "read")).toBe(true);
		expect(hasScope(["read"], "write")).toBe(false);
		expect(hasScope(["read", "write"], "hardware")).toBe(false);
	});

	test("scope guards", () => {
		expect(isScope("read")).toBe(true);
		expect(isScope("admin")).toBe(true);
		expect(isScope("device")).toBe(true);
		expect(isScope("root")).toBe(false);
		expect(isOauthScope("hardware")).toBe(true);
		expect(isOauthScope("admin")).toBe(false);
		expect(isOauthScope("device")).toBe(false);
	});

	test("users cannot mint account tokens with the firmware-only device scope", () => {
		expect(API_TOKEN_GRANTABLE_SCOPES).toEqual([
			"read",
			"write",
			"hardware",
			"admin",
		]);
		expect(
			(API_TOKEN_GRANTABLE_SCOPES as readonly string[]).includes("device"),
		).toBe(false);
	});

	test("device tokens do not satisfy account scopes", () => {
		expect(hasScope(["device"], "read")).toBe(false);
		expect(hasScope(["device"], "hardware")).toBe(false);
		expect(hasScope(["device"], "device")).toBe(true);
		expect(hasScope(["admin"], "device")).toBe(true);
	});

	test("defaults: API and OAuth both start read+write", () => {
		expect(DEFAULT_API_TOKEN_SCOPES).toEqual(["read", "write"]);
		expect(DEFAULT_OAUTH_SCOPES).toEqual(["read", "write"]);
	});

	test("403 hint names the missing scope and how to get it", () => {
		const hint = scopeHint("hardware", ["read", "write"]);
		expect(hint).toContain("hardware");
		expect(hint).toContain("read, write");
		expect(hint).toContain("Tokens");
		expect(hint).toContain("consent");
	});

	test("device-scope hint points at reflashing, not at API tokens", () => {
		const hint = scopeHint("device", ["read"]);
		expect(hint).toContain("reflash");
		expect(hint).not.toContain("Tokens page");
	});
});
