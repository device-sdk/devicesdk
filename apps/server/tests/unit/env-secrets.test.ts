import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMigrations } from "../../src/db/migrate";
import {
	decryptEnvValue,
	encryptEnvValue,
	isEncryptedEnvValue,
} from "../../src/foundation/envSecrets";
import type { ServerLogger } from "../../src/foundation/logger";
import { DeviceSession } from "../../src/runtime/deviceSession";
import { FsBlobStore } from "../../src/storage/fsBlobStore";

const MIGRATIONS_DIR = fileURLToPath(
	new URL("../../migrations", import.meta.url),
);

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dsdk-env-secret-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("env secret encryption", () => {
	test("round-trips values with random IVs and never embeds plaintext", () => {
		const key = "test-api-token-secret";
		const plaintext = "s3cret-value-com-acentos-ção";
		const first = encryptEnvValue(plaintext, key, "proj-1", "API_KEY");
		const second = encryptEnvValue(plaintext, key, "proj-1", "API_KEY");
		expect(first).not.toBe(second);
		expect(isEncryptedEnvValue(first)).toBe(true);
		expect(first.startsWith("enc:v1:")).toBe(true);
		expect(first).not.toContain(plaintext);
		expect(decryptEnvValue(first, key, "proj-1", "API_KEY")).toBe(plaintext);
		expect(decryptEnvValue(second, key, "proj-1", "API_KEY")).toBe(plaintext);
	});

	test("rejects a wrong key and leaves non-encrypted values untouched", () => {
		const encrypted = encryptEnvValue("hidden", "key-one", "proj-1", "KEY");
		expect(() =>
			decryptEnvValue(encrypted, "key-two", "proj-1", "KEY"),
		).toThrow(/Failed to decrypt/);
		expect(decryptEnvValue("plain-legacy", "key-one", "proj-1", "KEY")).toBe(
			"plain-legacy",
		);
	});

	test("binds ciphertext to project and key (swapping rows fails)", () => {
		const secret = "test-api-token-secret";
		const first = encryptEnvValue("value-a", secret, "proj-1", "KEY_A");
		const second = encryptEnvValue("value-b", secret, "proj-1", "KEY_B");
		// Ciphertext from KEY_A replayed under KEY_B (or another project) fails.
		expect(() => decryptEnvValue(first, secret, "proj-1", "KEY_B")).toThrow(
			/Failed to decrypt/,
		);
		expect(() => decryptEnvValue(first, secret, "proj-2", "KEY_A")).toThrow(
			/Failed to decrypt/,
		);
		expect(decryptEnvValue(second, secret, "proj-1", "KEY_B")).toBe("value-b");
	});

	test("readEnvVars skips only the secret row that fails to decrypt", () => {
		const db = new Database(":memory:");
		try {
			db.exec(
				"CREATE TABLE project_env_vars (id TEXT, project_id TEXT, key TEXT, value TEXT, secret INTEGER, created_at INTEGER, updated_at INTEGER)",
			);
			db.exec(
				"CREATE TABLE devices (id TEXT, protocol INTEGER, capabilities TEXT, limits TEXT, firmware_version TEXT, device_type TEXT, last_error_message TEXT, last_error_kind TEXT, last_error_at INTEGER)",
			);
			const secret = "test-api-token-secret";
			const good = encryptEnvValue("good-value", secret, "proj-1", "GOOD");
			const broken = encryptEnvValue("broken-value", secret, "proj-1", "BAD");
			const parts = broken.split(":");
			const tamperedData = parts[3]?.startsWith("A")
				? `B${parts[3].slice(1)}`
				: `A${parts[3]?.slice(1)}`;
			const tampered = [...parts.slice(0, 3), tamperedData].join(":");
			db.query(
				"INSERT INTO project_env_vars VALUES (?1, ?2, ?3, ?4, ?5, 1, 1)",
			).run("1", "proj-1", "PUBLIC", "public-value", 0);
			db.query(
				"INSERT INTO project_env_vars VALUES (?1, ?2, ?3, ?4, ?5, 1, 1)",
			).run("2", "proj-1", "GOOD", good, 1);
			db.query(
				"INSERT INTO project_env_vars VALUES (?1, ?2, ?3, ?4, ?5, 1, 1)",
			).run("3", "proj-1", "BAD", tampered, 1);

			const warnings: { message: string; context?: unknown }[] = [];
			const logger = {
				warn: (message: string, context?: Record<string, unknown>) =>
					warnings.push({ message, context }),
			} as unknown as ServerLogger;
			const session = new DeviceSession("proj-1", "dev-1", {
				db,
				scripts: new FsBlobStore(join(dir, "scripts")),
				logger,
				apiTokenSecret: secret,
				makeBridge: () => async () => {
					throw new Error("bridge not used");
				},
			});
			const vars = (
				session as unknown as {
					readEnvVars(projectId: string): Record<string, string>;
				}
			).readEnvVars("proj-1");

			expect(vars).toEqual({ PUBLIC: "public-value", GOOD: "good-value" });
			expect(warnings).toHaveLength(1);
			expect(warnings[0]?.message).toContain("omitting");
			expect(warnings[0]?.context).toEqual({ key: "BAD" });
			const serialized = JSON.stringify(warnings);
			expect(serialized).not.toContain("broken-value");
			expect(serialized).not.toContain(good);
		} finally {
			db.close();
		}
	});
});

describe("0042 env secret migration", () => {
	test("adds secret defaulting to false and keeps existing rows intact", () => {
		const legacyMigrations = join(dir, "legacy-migrations");
		const dbPath = join(dir, "db.sqlite");
		// Recreate a pre-0042 database by applying every migration except 0042.
		Bun.spawnSync(["mkdir", "-p", legacyMigrations]);
		for (const file of readdirSync(MIGRATIONS_DIR)) {
			if (!file.endsWith(".sql") || file.startsWith("0042_")) continue;
			copyFileSync(join(MIGRATIONS_DIR, file), join(legacyMigrations, file));
		}
		const db = new Database(dbPath, { create: true });
		try {
			applyMigrations(db, legacyMigrations);
			db.query(
				"INSERT INTO projects (id, user_id, project_slug, created_at) VALUES (?1, ?2, ?3, ?4)",
			).run("p1", "u1", "legacy", 1);
			db.query(
				"INSERT INTO project_env_vars (id, project_id, key, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
			).run("e1", "p1", "LEGACY_KEY", "legacy-value", 1, 1);

			const applied = applyMigrations(db, MIGRATIONS_DIR);
			expect(applied).toEqual(["0042_add_env_var_secret.sql"]);

			const row = db
				.query(
					"SELECT value, secret FROM project_env_vars WHERE key = 'LEGACY_KEY'",
				)
				.get() as { value: string; secret: number };
			expect(row.value).toBe("legacy-value");
			expect(row.secret).toBe(0);
		} finally {
			db.close();
		}
	});
});
