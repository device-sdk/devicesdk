import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config";

describe("loadConfig PORT validation", () => {
	test("defaults to 8080 when PORT is unset or empty", () => {
		expect(loadConfig({}).port).toBe(8080);
		expect(loadConfig({ PORT: "" }).port).toBe(8080);
		expect(loadConfig({ PORT: "  " }).port).toBe(8080);
	});

	test("accepts a valid port", () => {
		expect(loadConfig({ PORT: "3000" }).port).toBe(3000);
		expect(loadConfig({ PORT: "1" }).port).toBe(1);
		expect(loadConfig({ PORT: "65535" }).port).toBe(65535);
	});

	test("rejects non-numeric PORT", () => {
		expect(() => loadConfig({ PORT: "abc" })).toThrow(/Invalid PORT "abc"/);
		expect(() => loadConfig({ PORT: "80a" })).toThrow(/Invalid PORT/);
	});

	test("rejects out-of-range and non-integer PORTs", () => {
		expect(() => loadConfig({ PORT: "0" })).toThrow(/Invalid PORT "0"/);
		expect(() => loadConfig({ PORT: "-1" })).toThrow(/Invalid PORT "-1"/);
		expect(() => loadConfig({ PORT: "70000" })).toThrow(/Invalid PORT "70000"/);
		expect(() => loadConfig({ PORT: "8080.5" })).toThrow(
			/Invalid PORT "8080\.5"/,
		);
	});
});

describe("loadConfig SIMULATE_SANDBOX", () => {
	test("defaults to auto with inline enabled", () => {
		const config = loadConfig({});
		expect(config.simulate).toEqual({ mode: "auto", inlineEnabled: true });
	});

	test("accepts auto/off/unsafe (case-insensitive) and SIMULATE_INLINE", () => {
		expect(loadConfig({ SIMULATE_SANDBOX: "off" }).simulate.mode).toBe("off");
		expect(loadConfig({ SIMULATE_SANDBOX: "UNSAFE" }).simulate.mode).toBe(
			"unsafe",
		);
		expect(
			loadConfig({ SIMULATE_SANDBOX: "auto", SIMULATE_INLINE: "0" }).simulate,
		).toEqual({ mode: "auto", inlineEnabled: false });
	});

	test("rejects an unknown mode at boot", () => {
		expect(() => loadConfig({ SIMULATE_SANDBOX: "bwrap" })).toThrow(
			/Invalid SIMULATE_SANDBOX "bwrap"/,
		);
	});
});

describe("loadConfig METRICS_TOKEN", () => {
	test("metrics are disabled unless a token is configured", () => {
		expect(loadConfig({}).metricsToken).toBeNull();
		expect(loadConfig({ METRICS_TOKEN: "   " }).metricsToken).toBeNull();
	});

	test("reads METRICS_TOKEN from env and trims it", () => {
		expect(
			loadConfig({ METRICS_TOKEN: "  metrics-secret  " }).metricsToken,
		).toBe("metrics-secret");
	});

	test("reads METRICS_TOKEN_FILE and lets env take precedence", () => {
		const dir = mkdtempSync(join(tmpdir(), "dsdk-metrics-token-"));
		try {
			const file = join(dir, "token");
			writeFileSync(file, "file-secret\n");
			expect(loadConfig({ METRICS_TOKEN_FILE: file }).metricsToken).toBe(
				"file-secret",
			);
			expect(
				loadConfig({ METRICS_TOKEN: "env-secret", METRICS_TOKEN_FILE: file })
					.metricsToken,
			).toBe("env-secret");
			// A blank METRICS_TOKEN falls back to the file.
			expect(
				loadConfig({ METRICS_TOKEN: "   ", METRICS_TOKEN_FILE: file })
					.metricsToken,
			).toBe("file-secret");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("an empty METRICS_TOKEN_FILE disables metrics", () => {
		const dir = mkdtempSync(join(tmpdir(), "dsdk-metrics-token-"));
		try {
			const file = join(dir, "empty");
			writeFileSync(file, "  \n");
			expect(loadConfig({ METRICS_TOKEN_FILE: file }).metricsToken).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("rejects tokens containing whitespace", () => {
		expect(() => loadConfig({ METRICS_TOKEN: "two words" })).toThrow(
			/must not contain whitespace/,
		);
	});

	test("rejects an unreadable METRICS_TOKEN_FILE at boot", () => {
		expect(() =>
			loadConfig({ METRICS_TOKEN_FILE: "/nonexistent/metrics-token" }),
		).toThrow(/Invalid METRICS_TOKEN_FILE/);
	});
});

describe("loadConfig MCP v2 settings (plans/024)", () => {
	test("MCP_LEGACY_CLIENTS defaults to stateless, accepts reject", () => {
		expect(loadConfig({}).mcpLegacyClients).toBe("stateless");
		expect(
			loadConfig({ MCP_LEGACY_CLIENTS: "stateless" }).mcpLegacyClients,
		).toBe("stateless");
		expect(loadConfig({ MCP_LEGACY_CLIENTS: "REJECT" }).mcpLegacyClients).toBe(
			"reject",
		);
	});

	test("rejects an unknown MCP_LEGACY_CLIENTS value at boot", () => {
		expect(() => loadConfig({ MCP_LEGACY_CLIENTS: "serve" })).toThrow(
			/Invalid MCP_LEGACY_CLIENTS "serve": expected stateless or reject/,
		);
	});

	test("MCP allowed hosts include local names and extend with MCP_ALLOWED_HOSTS", () => {
		const defaults = loadConfig({ MDNS_HOSTNAME: "mydev" }).mcpAllowedHosts;
		expect(defaults).toEqual(
			expect.arrayContaining([
				"localhost",
				"127.0.0.1",
				"[::1]",
				"mydev.local",
			]),
		);
		const custom = loadConfig({
			MCP_ALLOWED_HOSTS: "Proxy.Example.Test, ::1, [2001:db8::1]",
		}).mcpAllowedHosts;
		expect(custom).toEqual(
			expect.arrayContaining(["proxy.example.test", "[::1]", "[2001:db8::1]"]),
		);
		// Defaults stay present so loopback always works.
		expect(custom).toContain("localhost");
	});

	test("rejects malformed MCP_ALLOWED_HOSTS entries at boot", () => {
		expect(() =>
			loadConfig({ MCP_ALLOWED_HOSTS: "https://proxy.example.test" }),
		).toThrow(/Invalid MCP_ALLOWED_HOSTS/);
		expect(() =>
			loadConfig({ MCP_ALLOWED_HOSTS: "proxy.example.test:8080" }),
		).toThrow(/no port/);
		expect(() => loadConfig({ MCP_ALLOWED_HOSTS: "a.test/b" })).toThrow(
			/Invalid MCP_ALLOWED_HOSTS/,
		);
	});

	test("PUBLIC_URL adds its hostname to the MCP allowlist", () => {
		const config = loadConfig({
			PUBLIC_URL: "https://Public.Example.Test:8443/base",
		});
		expect(config.publicUrl).toBe("https://Public.Example.Test:8443/base");
		expect(config.mcpAllowedHosts).toContain("public.example.test");
		expect(config.mcpAllowedHosts).toContain("localhost");

		const ipv6 = loadConfig({ PUBLIC_URL: "http://[2001:db8::5]:8080/" });
		expect(ipv6.mcpAllowedHosts).toContain("[2001:db8::5]");

		expect(loadConfig({ PUBLIC_URL: "   " }).publicUrl).toBeNull();
	});

	test("rejects malformed PUBLIC_URL at boot", () => {
		expect(() => loadConfig({ PUBLIC_URL: "not a url" })).toThrow(
			/Invalid PUBLIC_URL/,
		);
		expect(() => loadConfig({ PUBLIC_URL: "ftp://example.test" })).toThrow(
			/Invalid PUBLIC_URL/,
		);
		expect(() =>
			loadConfig({ PUBLIC_URL: "https://user:pass@example.test" }),
		).toThrow(/without credentials/);
	});
});

describe("loadConfig OAuth CIMD settings (plans/024 F5.3)", () => {
	test("defaults to disabled and derives no https issuer without PUBLIC_URL", () => {
		const config = loadConfig({});
		expect(config.oauthCimd.enabled).toBe(false);
		expect(config.oauthCimd.allowedHosts).toEqual([]);
		expect(config.httpsIssuer).toBeNull();
		expect(config.publicUrl).toBeNull();
	});

	test("https PUBLIC_URL becomes the canonical issuer (trailing slashes removed)", () => {
		const config = loadConfig({
			PUBLIC_URL: "https://Public.Example.Test/",
		});
		expect(config.httpsIssuer).toBe("https://Public.Example.Test");
		expect(
			loadConfig({ PUBLIC_URL: "https://example.test/base/" }).httpsIssuer,
		).toBe("https://example.test/base");
		expect(
			loadConfig({ PUBLIC_URL: "http://example.test" }).httpsIssuer,
		).toBeNull();
	});

	test("enabled requires an https PUBLIC_URL and a non-empty allowlist", () => {
		const ok = loadConfig({
			OAUTH_CIMD_ENABLED: "true",
			OAUTH_CIMD_ALLOWED_HOSTS: "Client.Example.Test, *.example.org, *",
			PUBLIC_URL: "https://issuer.example.test",
		});
		expect(ok.oauthCimd.enabled).toBe(true);
		expect(ok.oauthCimd.allowedHosts).toEqual([
			"client.example.test",
			"*.example.org",
			"*",
		]);

		expect(() =>
			loadConfig({
				OAUTH_CIMD_ENABLED: "true",
				OAUTH_CIMD_ALLOWED_HOSTS: "client.example.test",
			}),
		).toThrow(/requires PUBLIC_URL/);
		expect(() =>
			loadConfig({
				OAUTH_CIMD_ENABLED: "true",
				OAUTH_CIMD_ALLOWED_HOSTS: "client.example.test",
				PUBLIC_URL: "http://issuer.example.test",
			}),
		).toThrow(/requires PUBLIC_URL to be an absolute https URL/);
		for (const allowed of [undefined, "", "   ", ", ,"]) {
			expect(() =>
				loadConfig({
					OAUTH_CIMD_ENABLED: "true",
					...(allowed !== undefined
						? { OAUTH_CIMD_ALLOWED_HOSTS: allowed }
						: {}),
					PUBLIC_URL: "https://issuer.example.test",
				}),
			).toThrow(/requires OAUTH_CIMD_ALLOWED_HOSTS/);
		}
	});

	test("rejects malformed allowlist entries at boot", () => {
		expect(() =>
			loadConfig({
				OAUTH_CIMD_ALLOWED_HOSTS: "https://bad.example.test",
			}),
		).toThrow(/Invalid OAUTH_CIMD_ALLOWED_HOSTS/);
	});

	test("validates cache TTL bounds, concurrency and rate limits", () => {
		const defaults = loadConfig({});
		expect(defaults.oauthCimd.cacheTtlSeconds).toBe(3600);
		expect(defaults.oauthCimd.timeoutMs).toBe(5000);
		expect(defaults.oauthCimd.maxBytes).toBe(5120);
		expect(defaults.oauthCimd.maxConcurrency).toBeGreaterThan(0);

		expect(
			loadConfig({
				OAUTH_CIMD_CACHE_TTL_SECONDS: "60",
				OAUTH_CIMD_CACHE_MAX_ENTRIES: "1",
				OAUTH_CIMD_MAX_CONCURRENCY: "1",
				OAUTH_CIMD_RATE_PER_URL_PER_MIN: "0",
			}).oauthCimd,
		).toMatchObject({
			cacheTtlSeconds: 60,
			cacheMaxEntries: 1,
			maxConcurrency: 1,
			ratePerUrlPerMinute: 0,
		});
		expect(
			loadConfig({ OAUTH_CIMD_CACHE_TTL_SECONDS: "86400" }).oauthCimd
				.cacheTtlSeconds,
		).toBe(86400);

		for (const ttl of ["59", "86401", "abc", "-1"]) {
			expect(() => loadConfig({ OAUTH_CIMD_CACHE_TTL_SECONDS: ttl })).toThrow(
				/OAUTH_CIMD_CACHE_TTL_SECONDS/,
			);
		}
		expect(() => loadConfig({ OAUTH_CIMD_MAX_CONCURRENCY: "0" })).toThrow(
			/OAUTH_CIMD_MAX_CONCURRENCY/,
		);
		expect(() => loadConfig({ OAUTH_CIMD_CACHE_MAX_ENTRIES: "0" })).toThrow(
			/OAUTH_CIMD_CACHE_MAX_ENTRIES/,
		);
		expect(() => loadConfig({ OAUTH_CIMD_RATE_GLOBAL_PER_MIN: "-1" })).toThrow(
			/OAUTH_CIMD_RATE_GLOBAL_PER_MIN/,
		);
	});
});

describe("loadConfig OAuth CIMD proxy environment incompatibility", () => {
	const baseEnv = {
		OAUTH_CIMD_ENABLED: "true",
		OAUTH_CIMD_ALLOWED_HOSTS: "client.example.test",
		PUBLIC_URL: "https://issuer.example.test",
	};
	const proxyNames = [
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"ALL_PROXY",
		"http_proxy",
		"https_proxy",
		"all_proxy",
	];

	for (const name of proxyNames) {
		test(`refuses to boot with ${name} set while CIMD is enabled`, () => {
			const value = "http://proxy.example.invalid:8080";
			let message = "";
			try {
				loadConfig({ ...baseEnv, [name]: value });
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			}
			expect(message).toContain(name);
			expect(message).toMatch(/proxy/i);
			expect(message).not.toContain(value);
		});
	}

	test("detects proxy variables in any capitalization", () => {
		for (const name of ["Https_Proxy", "hTtP_pRoXy", "aLl_PrOxY"]) {
			expect(() =>
				loadConfig({ ...baseEnv, [name]: "http://proxy.example.invalid:8080" }),
			).toThrow(new RegExp(name));
		}
	});

	test("empty proxy variables and NO_PROXY alone do not block startup", () => {
		for (const name of proxyNames) {
			expect(loadConfig({ ...baseEnv, [name]: "" }).oauthCimd.enabled).toBe(
				true,
			);
			expect(loadConfig({ ...baseEnv, [name]: "   " }).oauthCimd.enabled).toBe(
				true,
			);
		}
		const noProxy = loadConfig({
			...baseEnv,
			NO_PROXY: "127.0.0.1,localhost",
			no_proxy: "127.0.0.1,localhost",
		});
		expect(noProxy.oauthCimd.enabled).toBe(true);
	});

	test("proxy variables are ignored when CIMD is disabled", () => {
		for (const name of proxyNames) {
			const config = loadConfig({
				OAUTH_CIMD_ENABLED: "false",
				[name]: "http://proxy.example.invalid:8080",
			});
			expect(config.oauthCimd.enabled).toBe(false);
		}
	});
});

describe("alerts config", () => {
	const load = (env: Record<string, string>) =>
		loadConfig({ DEVICESDK_ALLOW_PLAINTEXT: "1", ...env }).alerts;

	test("is disabled by default", () => {
		expect(load({})).toEqual({
			webhookUrl: null,
			webhookSecret: null,
			ntfyUrl: null,
			ntfyToken: null,
			offlineDelayMs: 120_000,
			errorCooldownMs: 3_600_000,
		});
	});

	test("rejects unusable values without echoing the URL", () => {
		for (const env of [
			{ ALERT_WEBHOOK_URL: "secret-not-a-url" },
			{ ALERT_WEBHOOK_URL: "ftp://secret.example/x" },
			{ ALERT_WEBHOOK_URL: "https://user:secret@example.com/x" },
			{ ALERT_NTFY_URL: "https://ntfy.sh/" },
		]) {
			let message = "";
			try {
				load(env as Record<string, string>);
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message).toContain("Invalid ALERT_");
			expect(message).not.toContain("secret");
		}
		expect(() => load({ ALERT_OFFLINE_DELAY_SECONDS: "-1" })).toThrow();
		expect(() => load({ ALERT_ERROR_COOLDOWN_SECONDS: "1.5" })).toThrow();
	});
});

describe("loadConfig SECURE_COOKIES", () => {
	const PLAIN = { TLS_ENABLED: "false", DEVICESDK_ALLOW_PLAINTEXT: "1" };

	test("is on with TLS, or with a proxy in front of plain HTTP", () => {
		expect(loadConfig({ TLS_ENABLED: "true" }).secureCookies).toBe(true);
		expect(loadConfig({ ...PLAIN, TRUST_PROXY: "1" }).secureCookies).toBe(true);
	});

	test("is off on a plain HTTP server, where browsers would drop the cookie", () => {
		expect(loadConfig(PLAIN).secureCookies).toBe(false);
		expect(loadConfig({ ...PLAIN, SECURE_COOKIES: "true" }).secureCookies).toBe(
			true,
		);
	});
});
