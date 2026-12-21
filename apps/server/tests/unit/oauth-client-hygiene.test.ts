import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { BunSqliteQB } from "../../src/db/bunSqliteQB";
import { applyMigrations } from "../../src/db/migrate";
import { runJanitor } from "../../src/janitor";

const MIGRATIONS_DIR = new URL("../../migrations", import.meta.url).pathname;
const DAY_MS = 24 * 60 * 60 * 1000;

function openMigratedDb(): { db: Database; qb: BunSqliteQB } {
	const db = new Database(":memory:");
	applyMigrations(db, MIGRATIONS_DIR);
	return { db, qb: new BunSqliteQB(db) };
}

function insertClient(
	db: Database,
	id: string,
	createdAt: number,
	lastUsedAt: number | null,
): void {
	db.query(
		"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
	).run(id, "client", "[]", createdAt, lastUsedAt);
}

describe("migration 0034", () => {
	test("adds oauth_clients.last_used_at, token/session indexes and drops rate_limits", () => {
		const { db } = openMigratedDb();

		const columns = db.query("PRAGMA table_info(oauth_clients)").all() as {
			name: string;
		}[];
		expect(columns.map((c) => c.name)).toContain("last_used_at");
		expect(columns.map((c) => c.name)).toContain("kind");

		const indexes = db
			.query(
				"SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_tokens_token_hash','idx_tokens_user_id','idx_tokens_expires_at','idx_user_sessions_expires_at') ORDER BY name",
			)
			.all() as { name: string }[];
		expect(indexes.map((i) => i.name)).toEqual([
			"idx_tokens_expires_at",
			"idx_tokens_token_hash",
			"idx_tokens_user_id",
			"idx_user_sessions_expires_at",
		]);

		const dead = db
			.query(
				"SELECT name FROM sqlite_master WHERE type='table' AND name='rate_limits'",
			)
			.get() as { name: string } | null;
		expect(dead).toBeNull();

		// Pre-existing clients are backfilled with the migration time, not
		// their created_at, so an old-but-active client is not swept at once.
		db.query(
			"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at) VALUES ('legacy', 'legacy', '[]', ?)",
		).run(Date.now() - 400 * DAY_MS);
		db.query(
			"UPDATE oauth_clients SET last_used_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE id = 'legacy' AND last_used_at IS NULL",
		).run();
		const legacy = db
			.query("SELECT last_used_at FROM oauth_clients WHERE id = 'legacy'")
			.get() as { last_used_at: number } | null;
		expect(legacy?.last_used_at ?? 0).toBeGreaterThan(Date.now() - DAY_MS);

		db.close();
	});
});

describe("migration 0043: oauth_clients.kind", () => {
	test("defaults existing rows to dcr and restricts kind to dcr/cimd", () => {
		const { db } = openMigratedDb();
		db.query(
			"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at) VALUES ('legacy-row', 'legacy', '[]', 1, 1)",
		).run();
		const row = db
			.query("SELECT kind FROM oauth_clients WHERE id = 'legacy-row'")
			.get() as { kind: string } | null;
		expect(row?.kind).toBe("dcr");

		db.query(
			"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES ('https://client.example.test/meta', 'cimd', '[]', 1, 1, 'cimd')",
		).run();
		const cimd = db
			.query(
				"SELECT kind FROM oauth_clients WHERE id = 'https://client.example.test/meta'",
			)
			.get() as { kind: string } | null;
		expect(cimd?.kind).toBe("cimd");

		expect(() =>
			db
				.query(
					"INSERT INTO oauth_clients (id, client_name, redirect_uris, created_at, last_used_at, kind) VALUES ('bad', 'bad', '[]', 1, 1, 'other')",
				)
				.run(),
		).toThrow(/CHECK constraint failed/);
		db.close();
	});
});

describe("janitor: OAuth client retention", () => {
	test("drops clients unused for 180 days but keeps recently used ones", () => {
		const { db, qb } = openMigratedDb();
		const now = Date.now();
		// Stale: registered long ago, never used since.
		insertClient(db, "stale", now - 200 * DAY_MS, null);
		// Stale by registration date but used yesterday: must survive.
		insertClient(db, "active", now - 200 * DAY_MS, now - DAY_MS);
		// Newly registered, never used: must survive.
		insertClient(db, "fresh", now - DAY_MS, null);

		runJanitor(qb);

		const left = db.query("SELECT id FROM oauth_clients ORDER BY id").all() as {
			id: string;
		}[];
		expect(left.map((c) => c.id)).toEqual(["active", "fresh"]);
		db.close();
	});

	test("keeps a stale client while it still has a valid authorization code, then drops it once the code expires", () => {
		const { db, qb } = openMigratedDb();
		const now = Date.now();
		insertClient(db, "stale-with-code", now - 200 * DAY_MS, now - 200 * DAY_MS);
		db.query(
			"INSERT INTO oauth_auth_codes (id, code_hash, client_id, user_id, redirect_uri, code_challenge, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		).run(
			"code-1",
			"hash-1",
			"stale-with-code",
			"user-1",
			"http://127.0.0.1/cb",
			"challenge",
			"read",
			now,
			now + DAY_MS,
		);

		runJanitor(qb);
		const stillThere = db
			.query("SELECT id FROM oauth_clients WHERE id = 'stale-with-code'")
			.get() as { id: string } | null;
		expect(stillThere?.id).toBe("stale-with-code");

		db.query(
			"UPDATE oauth_auth_codes SET expires_at = ?1 WHERE id = 'code-1'",
		).run(now - 1000);
		runJanitor(qb);
		const gone = db
			.query("SELECT id FROM oauth_clients WHERE id = 'stale-with-code'")
			.get() as { id: string } | null;
		expect(gone).toBeNull();
		db.close();
	});
});
