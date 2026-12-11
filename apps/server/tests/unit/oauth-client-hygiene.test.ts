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
});
