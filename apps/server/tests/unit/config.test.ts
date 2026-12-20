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
