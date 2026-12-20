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
		const first = encryptEnvValue(plaintext, key);
		const second = encryptEnvValue(plaintext, key);
		expect(first).not.toBe(second);
		expect(isEncryptedEnvValue(first)).toBe(true);
		expect(first).not.toContain(plaintext);
		expect(decryptEnvValue(first, key)).toBe(plaintext);
		expect(decryptEnvValue(second, key)).toBe(plaintext);
	});

	test("rejects a wrong key and leaves non-encrypted values untouched", () => {
		const encrypted = encryptEnvValue("hidden", "key-one");
		expect(() => decryptEnvValue(encrypted, "key-two")).toThrow(
			/Failed to decrypt/,
		);
		expect(decryptEnvValue("plain-legacy", "key-one")).toBe("plain-legacy");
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
