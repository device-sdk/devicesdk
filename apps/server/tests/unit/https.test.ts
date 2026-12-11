import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
	isLoopbackAddress,
	isSecureTransport,
	requireHttpsForOAuth,
	requireHttpsForOAuthWellKnown,
} from "../../src/foundation/https";
import type { Env, Variables } from "../../src/types";

const base = {
	protocol: "http:",
	remoteIp: "203.0.113.5",
	trustProxy: false,
} as const;

describe("https detection: pure transport rules", () => {
	test("https scheme is always secure", () => {
		expect(
			isSecureTransport({
				...base,
				protocol: "https:",
				remoteIp: "203.0.113.5",
			}),
		).toBe(true);
	});

	test("plain HTTP with a non-loopback peer is insecure even if Host says localhost", () => {
		// Host is not part of the input on purpose: it is attacker-controlled.
		expect(isSecureTransport({ ...base })).toBe(false);
	});

	test("plain HTTP from a loopback peer is secure", () => {
		expect(isSecureTransport({ ...base, remoteIp: "127.0.0.1" })).toBe(true);
		expect(isSecureTransport({ ...base, remoteIp: "::1" })).toBe(true);
		expect(isSecureTransport({ ...base, remoteIp: "::ffff:127.0.0.1" })).toBe(
			true,
		);
	});

	test("missing peer address fails closed", () => {
		expect(isSecureTransport({ ...base, remoteIp: null })).toBe(false);
	});

	test("without TRUST_PROXY forwarded headers are ignored", () => {
		expect(
			isSecureTransport({
				...base,
				forwardedProto: "https",
			}),
		).toBe(false);
		expect(
			isSecureTransport({
				...base,
				remoteIp: "127.0.0.1",
				forwardedProto: "http",
			}),
		).toBe(true);
	});

	test("with TRUST_PROXY the first X-Forwarded-Proto value prevails", () => {
		expect(
			isSecureTransport({
				...base,
				trustProxy: true,
				forwardedProto: "https",
			}),
		).toBe(true);
		expect(
			isSecureTransport({
				...base,
				trustProxy: true,
				forwardedProto: "HTTPS, http",
			}),
		).toBe(true);
		// The local-nginx hole: loopback peer, but the proxy says the client
		// came over HTTP.
		expect(
			isSecureTransport({
				...base,
				remoteIp: "127.0.0.1",
				trustProxy: true,
				forwardedProto: "http",
			}),
		).toBe(false);
	});

	test("loopback shortcut also requires a loopback client in X-Forwarded-For", () => {
		expect(
			isSecureTransport({
				...base,
				remoteIp: "127.0.0.1",
				trustProxy: true,
			}),
		).toBe(true);
		expect(
			isSecureTransport({
				...base,
				remoteIp: "127.0.0.1",
				trustProxy: true,
				forwardedFor: "203.0.113.9",
			}),
		).toBe(false);
		expect(
			isSecureTransport({
				...base,
				remoteIp: "127.0.0.1",
				trustProxy: true,
				forwardedFor: "127.0.0.1, 203.0.113.9",
			}),
		).toBe(true);
	});

	test("address parsing", () => {
		expect(isLoopbackAddress("127.0.0.1")).toBe(true);
		expect(isLoopbackAddress("127.9.9.9")).toBe(true);
		expect(isLoopbackAddress("::1")).toBe(true);
		expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
		expect(isLoopbackAddress("192.168.1.1")).toBe(false);
		expect(isLoopbackAddress("::ffff:192.168.1.1")).toBe(false);
	});
});

describe("https detection: prefix gate", () => {
	function scratch(remoteIp: string) {
		const app = new Hono<{ Bindings: Env; Variables: Variables }>();
		app.use("/.well-known/*", requireHttpsForOAuthWellKnown);
		app.use("/oauth/*", requireHttpsForOAuth);
		app.get("/.well-known/oauth-future", (c) => c.json({ ok: true }));
		app.get("/.well-known/agent-skills", (c) => c.json({ ok: true }));
		app.get("/oauth/future", (c) => c.json({ ok: true }));
		const env = {
			config: { trustProxy: false },
			remoteIpResolver: () => remoteIp,
		} as unknown as Env;
		return { app, env };
	}

	test("future /oauth and /.well-known/oauth-* routes are gated automatically", async () => {
		const { app, env } = scratch("203.0.113.5");
		expect((await app.request("/oauth/future", {}, env)).status).toBe(403);
		expect(
			(await app.request("/.well-known/oauth-future", {}, env)).status,
		).toBe(403);
	});

	test("non-OAuth well-known resources stay public", async () => {
		const { app, env } = scratch("203.0.113.5");
		expect(
			(await app.request("/.well-known/agent-skills", {}, env)).status,
		).toBe(200);
	});

	test("loopback reaches the gated routes", async () => {
		const { app, env } = scratch("127.0.0.1");
		expect((await app.request("/oauth/future", {}, env)).status).toBe(200);
		expect(
			(await app.request("/.well-known/oauth-future", {}, env)).status,
		).toBe(200);
	});
});
