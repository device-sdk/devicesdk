import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	createStateStreamState,
	disposeStateStream,
	downsampleStates,
	fetchLatestStates,
	fetchStateHistory,
	flushPendingState,
	parseStateCursor,
	persistAndBroadcastState,
	pruneStateHistory,
	type StateStreamState,
} from "../../src/runtime/stateStore";
import type { RuntimeSocket } from "../../src/runtime/types";

const DEVICE = "dev-1";

function makeDb(): Database {
	const db = new Database(":memory:");
	db.exec(`
		CREATE TABLE device_entity_states (
			id TEXT PRIMARY KEY,
			device_id TEXT NOT NULL,
			entity_id TEXT NOT NULL,
			value TEXT NOT NULL,
			source TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		CREATE INDEX idx_entity_states_device_entity_created
			ON device_entity_states(device_id, entity_id, created_at);
		CREATE TABLE device_entity_state_latest (
			device_id TEXT NOT NULL,
			entity_id TEXT NOT NULL,
			value TEXT NOT NULL,
			source TEXT NOT NULL,
			updated_at INTEGER NOT NULL,
			PRIMARY KEY (device_id, entity_id)
		);
	`);
	return db;
}

function historyCount(db: Database, entityId: string): number {
	return (
		db
			.query(
				"SELECT COUNT(*) AS n FROM device_entity_states WHERE device_id = ?1 AND entity_id = ?2",
			)
			.get(DEVICE, entityId) as { n: number }
	).n;
}

function latestValue(db: Database, entityId: string): unknown {
	const row = db
		.query(
			"SELECT value FROM device_entity_state_latest WHERE device_id = ?1 AND entity_id = ?2",
		)
		.get(DEVICE, entityId) as { value: string } | null;
	return row ? JSON.parse(row.value) : undefined;
}

function emit(
	db: Database,
	state: StateStreamState,
	watchers: Set<RuntimeSocket>,
	entityId: string,
	value: unknown,
	now: number,
) {
	return persistAndBroadcastState(
		db,
		DEVICE,
		watchers,
		state,
		entityId,
		value,
		"user",
		now,
	);
}

describe("persistAndBroadcastState", () => {
	let db: Database;
	let sent: string[];
	let watchers: Set<RuntimeSocket>;
	let state: StateStreamState;

	beforeEach(() => {
		db = makeDb();
		sent = [];
		watchers = new Set([
			{
				send(message: string) {
					sent.push(message);
				},
			} as unknown as RuntimeSocket,
		]);
		state = createStateStreamState();
	});

	afterEach(() => db.close());

	test("broadcasts, upserts the last-known value and appends history", () => {
		const result = emit(db, state, watchers, "temperature", 21.5, 1_000);
		expect(result).toMatchObject({ persisted: true, throttled: false });

		expect(sent).toHaveLength(1);
		expect(JSON.parse(sent[0])).toEqual({
			event: "state",
			data: { entity_id: "temperature", value: 21.5, source: "user" },
		});
		expect(latestValue(db, "temperature")).toBe(21.5);
		expect(historyCount(db, "temperature")).toBe(1);
		expect(fetchLatestStates(db, DEVICE)).toHaveLength(1);
	});

	test("coalesces history writes within one second but keeps latest fresh", () => {
		emit(db, state, watchers, "temperature", 21, 1_000);
		const second = emit(db, state, watchers, "temperature", 22, 1_500);
		expect(second).toMatchObject({ persisted: true, throttled: true });
		expect(historyCount(db, "temperature")).toBe(1);
		expect(latestValue(db, "temperature")).toBe(22);
		// Both emissions still reached watchers.
		expect(sent).toHaveLength(2);
	});

	test("dedupes an unchanged value until the 5 minute heartbeat", () => {
		emit(db, state, watchers, "temperature", 21, 1_000);
		expect(emit(db, state, watchers, "temperature", 21, 10_000)).toMatchObject({
			persisted: true,
			throttled: true,
		});
		expect(historyCount(db, "temperature")).toBe(1);

		emit(db, state, watchers, "temperature", 21, 1_000 + 5 * 60_000 + 1);
		expect(historyCount(db, "temperature")).toBe(2);
	});

	test("oversized, invalid and non-serializable values broadcast without persisting", () => {
		expect(
			emit(db, state, watchers, "huge", "x".repeat(5_000), 1_000),
		).toMatchObject({ persisted: false, reason: "oversized" });
		expect(emit(db, state, watchers, "Not An Entity", 1, 1_100)).toMatchObject({
			persisted: false,
			reason: "invalid_entity",
		});
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(
			emit(db, state, watchers, "circular", circular, 1_200),
		).toMatchObject({ persisted: false, reason: "not_serializable" });

		expect(fetchLatestStates(db, DEVICE)).toHaveLength(0);
		expect(historyCount(db, "huge")).toBe(0);
		expect(historyCount(db, "circular")).toBe(0);
		// The watch protocol is unchanged: both the oversized and the invalid id
		// reached watchers. A circular value cannot be encoded for the wire.
		expect(sent).toHaveLength(2);
	});

	test("bounds writes per second and flushes the tail of a burst", () => {
		for (let i = 0; i < 60; i++) {
			emit(db, state, watchers, `sensor_${i}`, i, 1_000 + i);
		}
		const rows = db
			.query(
				"SELECT COUNT(*) AS n FROM device_entity_states WHERE device_id = ?1",
			)
			.get(DEVICE) as { n: number };
		expect(rows.n).toBe(50);
		// The newest 10 samples are held in memory, not lost.
		expect(fetchLatestStates(db, DEVICE)).toHaveLength(50);
		expect(state.pendingLatest.size).toBe(10);

		// The trailing flush (timer in production, called directly here) lands
		// the last sample of every entity, with its original timestamp.
		expect(flushPendingState(db, DEVICE, state, 2_000)).toBe(10);
		expect(fetchLatestStates(db, DEVICE)).toHaveLength(60);
		const total = db
			.query(
				"SELECT COUNT(*) AS n FROM device_entity_states WHERE device_id = ?1",
			)
			.get(DEVICE) as { n: number };
		expect(total.n).toBe(60);
		expect(state.pendingLatest.size).toBe(0);
	});

	test("a direct write cancels an older pending sample for the entity", () => {
		// Fill the window so the next samples are held for the trailing flush.
		for (let i = 0; i < 50; i++) {
			emit(db, state, watchers, `sensor_${i}`, i, 1_000 + i);
		}
		const held = emit(db, state, watchers, "sensor_50", "old", 1_200);
		expect(held).toMatchObject({ persisted: false, reason: "write_budget" });
		expect(state.pendingLatest.has("sensor_50")).toBe(true);

		// Next window: the same entity emits again and is written directly.
		const direct = emit(db, state, watchers, "sensor_50", "new", 2_000);
		expect(direct).toMatchObject({ persisted: true });
		expect(state.pendingLatest.has("sensor_50")).toBe(false);

		// Flushing must not resurrect the stale "old" sample.
		flushPendingState(db, DEVICE, state, 2_100);
		expect(latestValue(db, "sensor_50")).toBe("new");
		const values = db
			.query(
				"SELECT value FROM device_entity_states WHERE device_id = ?1 AND entity_id = 'sensor_50' ORDER BY created_at",
			)
			.all(DEVICE) as { value: string }[];
		expect(values.map((row) => JSON.parse(row.value))).toEqual(["new"]);
	});

	test("the flush skips a pending sample older than the last accepted write", () => {
		emit(db, state, watchers, "temperature", 10, 1_000);
		// Simulate a stale buffer that survived (e.g. a previous code path):
		// a newer value was accepted after this sample was queued.
		state.pendingLatest.set("temperature", {
			json: "5",
			source: "user",
			at: 500,
			wantHistory: true,
		});
		state.lastSeenAtByEntity.set("temperature", 1_000);
		expect(flushPendingState(db, DEVICE, state, 2_000)).toBe(0);
		expect(latestValue(db, "temperature")).toBe(10);
		expect(historyCount(db, "temperature")).toBe(1);
	});

	test("a duplicate value inside one second never reaches SQLite", () => {
		emit(db, state, watchers, "temperature", 21, 1_000);
		const second = emit(db, state, watchers, "temperature", 21, 1_200);
		expect(second).toEqual({ persisted: false, reason: "duplicate" });
		expect(historyCount(db, "temperature")).toBe(1);
		// A changed value inside the same second still refreshes latest.
		emit(db, state, watchers, "temperature", 22, 1_300);
		expect(latestValue(db, "temperature")).toBe(22);
		expect(historyCount(db, "temperature")).toBe(1);
	});

	test("rejects non-string entity ids without throwing", () => {
		for (const bad of [123, null, undefined, { id: "x" }]) {
			expect(
				persistAndBroadcastState(
					db,
					DEVICE,
					watchers,
					state,
					bad as unknown as string,
					1,
					"user",
					1_000,
				),
			).toMatchObject({ persisted: false, reason: "invalid_entity" });
		}
		expect(fetchLatestStates(db, DEVICE)).toHaveLength(0);
	});

	test("caps the number of entities per device", () => {
		for (let i = 0; i < 300; i++) {
			emit(db, state, watchers, `sensor_${i}`, i, 1_000 + i);
		}
		expect(state.knownEntities.size).toBe(256);
		const before = sent.length;
		expect(
			persistAndBroadcastState(
				db,
				DEVICE,
				watchers,
				state,
				"sensor_299",
				1,
				"user",
				2_000,
			),
		).toMatchObject({ persisted: false, reason: "entity_limit" });
		// Beyond the persistence cap the live broadcast still happens.
		expect(sent.length).toBe(before + 1);
		expect(fetchLatestStates(db, DEVICE).length).toBeLessThanOrEqual(256);
	});

	test("uses byte length, not character count, for the value cap", () => {
		// 2000 euro signs = 6000 UTF-8 bytes, under 4096 chars but over the cap.
		expect(
			emit(db, state, watchers, "prices", "\u20ac".repeat(2_000), 1_000),
		).toMatchObject({ persisted: false, reason: "oversized" });
	});

	test("a backwards clock still writes history instead of freezing", () => {
		emit(db, state, watchers, "temperature", 1, 10_000);
		expect(emit(db, state, watchers, "temperature", 2, 5_000)).toMatchObject({
			persisted: true,
			reason: "written",
		});
		expect(historyCount(db, "temperature")).toBe(2);
		expect(latestValue(db, "temperature")).toBe(2);
	});

	test("a database failure degrades to a db_error reason", () => {
		db.exec("DROP TABLE device_entity_state_latest");
		expect(emit(db, state, watchers, "temperature", 1, 1_000)).toMatchObject({
			persisted: false,
			reason: "db_error",
		});
	});

	test("dispose clears the trailing timer and buffered samples", () => {
		for (let i = 0; i < 60; i++) {
			emit(db, state, watchers, `sensor_${i}`, i, 1_000 + i);
		}
		expect(state.pendingLatest.size).toBe(10);
		disposeStateStream(state);
		expect(state.pendingLatest.size).toBe(0);
		expect(state.flushTimer).toBeNull();
	});

	test("prunes by retention and per-device overflow", () => {
		emit(db, state, watchers, "temperature", 1, 1_000);
		emit(db, state, watchers, "temperature", 2, 100_000);
		pruneStateHistory(db, DEVICE, 100_000 + 7 * 24 * 60 * 60 * 1000 + 1);
		expect(historyCount(db, "temperature")).toBe(0);
	});
});

describe("fetchStateHistory", () => {
	let db: Database;
	let state: StateStreamState;

	beforeEach(() => {
		db = makeDb();
		state = createStateStreamState();
		// Five rows, 10s apart, values 0..4.
		for (let i = 0; i < 5; i++) {
			emit(db, state, new Set(), "temperature", i, 1_000 + i * 10_000);
		}
	});

	afterEach(() => db.close());

	test("returns rows ascending, filtered by since/until", () => {
		const all = fetchStateHistory(db, DEVICE, "temperature");
		expect(all.states.map((row) => row.source)).toEqual([
			"user",
			"user",
			"user",
			"user",
			"user",
		]);
		const created = all.states.map((row) => row.created_at ?? 0);
		expect(created).toEqual([...created].sort((a, b) => a - b));

		const window = fetchStateHistory(db, DEVICE, "temperature", {
			since: 11_000,
			until: 31_000,
		});
		expect(window.states.map((row) => JSON.parse(row.value))).toEqual([
			1, 2, 3,
		]);
	});

	test("newest-N mode keeps ascending order and caps at the limit", () => {
		const page = fetchStateHistory(db, DEVICE, "temperature", { limit: 2 });
		expect(page.states.map((row) => JSON.parse(row.value))).toEqual([3, 4]);
		expect(page.next_cursor).toBeNull();
	});

	test("cursor paginates forward without duplicating rows", () => {
		const first = fetchStateHistory(db, DEVICE, "temperature", {
			since: 0,
			limit: 2,
		});
		expect(first.states.map((row) => JSON.parse(row.value))).toEqual([0, 1]);
		expect(first.next_cursor).not.toBeNull();

		const second = fetchStateHistory(db, DEVICE, "temperature", {
			since: 0,
			limit: 2,
			cursor: first.next_cursor ?? undefined,
		});
		expect(second.states.map((row) => JSON.parse(row.value))).toEqual([2, 3]);

		const third = fetchStateHistory(db, DEVICE, "temperature", {
			since: 0,
			limit: 2,
			cursor: second.next_cursor ?? undefined,
		});
		expect(third.states.map((row) => JSON.parse(row.value))).toEqual([4]);
		expect(third.next_cursor).toBeNull();
	});

	test("an invalid or forged cursor throws invalid_cursor", () => {
		for (const cursor of ["garbage", "-1_abc", "1.5_abc", "_abc", "12_"]) {
			expect(() =>
				fetchStateHistory(db, DEVICE, "temperature", {
					since: 0,
					limit: 2,
					cursor,
				}),
			).toThrowError(/Invalid cursor/);
		}
		expect(() =>
			fetchStateHistory(db, DEVICE, "temperature", {
				limit: 2,
				cursor: "garbage",
			}),
		).toThrowError(/Invalid cursor/);
	});

	test("parseStateCursor accepts the cursor the API emits", () => {
		expect(parseStateCursor("1700000000000_abc-def")).toEqual({
			createdAt: 1_700_000_000_000,
			id: "abc-def",
		});
		expect(parseStateCursor("nope")).toBeNull();
	});

	test("limit is clamped to the server maximum", () => {
		const page = fetchStateHistory(db, DEVICE, "temperature", {
			since: 0,
			limit: 1_000_000,
		});
		expect(page.states).toHaveLength(5);
	});
});

describe("downsampleStates", () => {
	test("keeps the last real sample per bucket", () => {
		const rows = Array.from({ length: 100 }, (_, i) => ({
			entity_id: "temperature",
			value: String(i),
			source: "user",
			created_at: 1_000 + i * 1_000,
		}));
		const sampled = downsampleStates(rows, 10);
		expect(sampled).toHaveLength(10);
		expect(sampled[sampled.length - 1].value).toBe("99");
		// Every returned row is a real input row, never an average.
		const inputs = new Set(rows.map((row) => row.value));
		for (const row of sampled) expect(inputs.has(String(row.value))).toBe(true);
	});

	test("returns the input untouched below the target", () => {
		const rows = [
			{ entity_id: "x", value: "1", source: "user", created_at: 1 },
		];
		expect(downsampleStates(rows, 10)).toBe(rows);
	});
});
