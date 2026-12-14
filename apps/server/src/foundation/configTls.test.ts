import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../config";

function env(overrides: Record<string, string> = {}) {
	return {
		DATA_DIR: mkdtempSync(join(tmpdir(), "cfg-tls-")),
		ENV: "production",
		MDNS_ENABLED: "0",
		...overrides,
	};
}

describe("TLS config", () => {
	test("production enables TLS and requires explicit plaintext", () => {
		const config = loadConfig(env());
		expect(config.tlsEnabled).toBe(true);
		expect(config.tlsAllowPlaintext).toBe(false);
		expect(() => loadConfig(env({ TLS_ENABLED: "0" }))).toThrow(
			/DEVICESDK_ALLOW_PLAINTEXT/,
		);
		const plain = loadConfig(
			env({ TLS_ENABLED: "0", DEVICESDK_ALLOW_PLAINTEXT: "1" }),
		);
		expect(plain.tlsEnabled).toBe(false);
		expect(plain.tlsAllowPlaintext).toBe(true);
	});

	test("local dev defaults to plaintext with the explicit flag for TLS", () => {
		const local = loadConfig(env({ ENV: "local" }));
		expect(local.tlsEnabled).toBe(false);
		const tls = loadConfig(env({ ENV: "local", TLS_ENABLED: "1" }));
		expect(tls.tlsEnabled).toBe(true);
		expect(tls.tlsPinnedCaFile).toBe("");
	});
});
