import type { Database, Statement } from "bun:sqlite";
import {
	STATE_CLEANUP_INTERVAL,
	STATE_CLEANUP_MIN_INTERVAL_MS,
	STATE_DEDUPE_HEARTBEAT_MS,
	STATE_ENTITY_ID_REGEX,
	STATE_HISTORY_MAX_LIMIT,
	STATE_MAX_ENTITIES,
	STATE_MAX_STORED,
	STATE_MAX_WRITES_PER_SECOND,
	STATE_MIN_PERSIST_INTERVAL_MS,
	STATE_RETENTION_MS,
	STATE_VALUE_MAX_LENGTH,
} from "../foundation/consts";
import { logger } from "../foundation/logger";
import { broadcastToWatchers } from "./logStore";
import type { RuntimeSocket } from "./types";

/**
 * Entity state persistence (plans/014, F3.5).
 *
 * `DEVICE.emitState` used to be broadcast-only: a watcher that connected a
 * second later saw nothing, and nothing was stored. This module mirrors the
 * device_logs approach:
 *  - every emission is broadcast with the existing wire shape (unchanged);
 *  - the last-known value per (device, entity) is upserted so new watchers get
 *    a `state` replay and REST/MCP/CLI can show it;
 *  - history rows are coalesced per entity (min 1 s apart), deduped against the
 *    previous value (kept every 5 min as a chart anchor), and bounded per
 *    entity (256), per device (10k rows) and per second (50 writes).
 *
 * Hot path: a repeated value inside one second never reaches SQLite; the
 * latest+history pair is one transaction over prepared statements. When the
 * per-second budget is exhausted the newest sample per entity is held in
 * memory and flushed by one trailing timer, so the last value of a burst is
 * never lost. Nothing here may throw into user code.
 */

interface PendingStateWrite {
	json: string;
	source: string;
	at: number;
	/** Whether this sample also qualified for a history row. */
	wantHistory: boolean;
}

export interface StateStreamState {
	/** History inserts since the session started (drives the cleanup). */
	stateWriteCount: number;
	lastStateCleanupAt: number;
	/** Last history write per entity (coalescing). */
	lastPersistAtByEntity: Map<string, number>;
	/** Last persisted JSON per entity (dedupe). */
	lastPersistedJsonByEntity: Map<string, string>;
	/** Last seen JSON/timestamp per entity (cheap duplicate skip). */
	lastSeenJsonByEntity: Map<string, string>;
	lastSeenAtByEntity: Map<string, number>;
	/** Entity ids known for this device, seeded from the latest table. */
	knownEntities: Set<string>;
	knownEntitiesLoaded: boolean;
	/** Newest sample held back by the write budget (one trailing flush). */
	pendingLatest: Map<string, PendingStateWrite>;
	flushTimer: ReturnType<typeof setTimeout> | null;
	/** Sliding write-budget window. */
	windowStart: number;
	windowWrites: number;
}

export function createStateStreamState(): StateStreamState {
	return {
		stateWriteCount: 0,
		lastStateCleanupAt: 0,
		lastPersistAtByEntity: new Map(),
		lastPersistedJsonByEntity: new Map(),
		lastSeenJsonByEntity: new Map(),
		lastSeenAtByEntity: new Map(),
		knownEntities: new Set(),
		knownEntitiesLoaded: false,
		pendingLatest: new Map(),
		flushTimer: null,
		windowStart: 0,
		windowWrites: 0,
	};
}

/** Clears the trailing-flush timer and drops buffered samples (device deleted). */
export function disposeStateStream(state: StateStreamState): void {
	if (state.flushTimer) {
		clearTimeout(state.flushTimer);
		state.flushTimer = null;
	}
	state.pendingLatest.clear();
}

export interface EntityStateRow {
	id?: string;
	entity_id: string;
	value: string;
	source: string;
	created_at?: number;
	updated_at?: number;
}

export type PersistStateReason =
	| "written"
	| "duplicate"
	| "invalid_entity"
	| "entity_limit"
	| "oversized"
	| "not_serializable"
	| "write_budget"
	| "db_error";

export type PersistStateResult =
	| { persisted: true; reason: "written"; throttled: boolean }
	| { persisted: false; reason: PersistStateReason };

// --- prepared statements / transactions --------------------------------------

const statementsByDb = new WeakMap<Database, Map<string, Statement>>();

function prepared(db: Database, sql: string): Statement {
	let cache = statementsByDb.get(db);
	if (!cache) {
		cache = new Map();
		statementsByDb.set(db, cache);
	}
	let statement = cache.get(sql);
	if (!statement) {
		statement = db.prepare(sql);
		cache.set(sql, statement);
	}
	return statement;
}

const transactionsByDb = new WeakMap<Database, (fn: () => void) => void>();

function transactionFor(db: Database): (fn: () => void) => void {
	let tx = transactionsByDb.get(db);
	if (!tx) {
		tx = db.transaction((fn: () => void) => fn());
		transactionsByDb.set(db, tx);
	}
	return tx;
}

const UPSERT_LATEST_SQL = `INSERT INTO device_entity_state_latest
	(device_id, entity_id, value, source, updated_at)
	VALUES (?1, ?2, ?3, ?4, ?5)
	ON CONFLICT (device_id, entity_id) DO UPDATE SET
		value = excluded.value,
		source = excluded.source,
		updated_at = excluded.updated_at`;

const UPSERT_LATEST_IF_NEWER_SQL = `${UPSERT_LATEST_SQL}
	WHERE excluded.updated_at > device_entity_state_latest.updated_at`;

const INSERT_OFFLINE_SQL = `INSERT INTO device_entity_states
	(id, device_id, entity_id, value, source, created_at)
	SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (
		SELECT 1 FROM device_entity_states
		WHERE device_id = ?2 AND entity_id = ?3 AND created_at = ?6
	)`;

const INSERT_HISTORY_SQL = `INSERT INTO device_entity_states
	(id, device_id, entity_id, value, source, created_at)
	VALUES (?1, ?2, ?3, ?4, ?5, ?6)`;

/** True when the value can be represented as JSON and fits the column cap. */
function encodeValue(value: unknown): string | null {
	try {
		return JSON.stringify(value ?? null);
	} catch {
		// Circular objects and BigInt are not representable; broadcast only.
		return null;
	}
}

/** True when `elapsed` is a plausible non-negative duration below `limit`. */
function within(elapsed: number, limit: number): boolean {
	return elapsed >= 0 && elapsed < limit;
}

function loadKnownEntities(
	db: Database,
	deviceId: string,
	state: StateStreamState,
): void {
	if (state.knownEntitiesLoaded) return;
	state.knownEntitiesLoaded = true;
	try {
		const rows = db
			.query(
				"SELECT entity_id FROM device_entity_state_latest WHERE device_id = ?1",
			)
			.all(deviceId) as { entity_id: string }[];
		for (const row of rows) {
			if (state.knownEntities.size >= STATE_MAX_ENTITIES) break;
			state.knownEntities.add(row.entity_id);
		}
	} catch (error) {
		logger.error(error, "Failed to load known entity ids");
	}
}

function shouldWriteHistory(
	state: StateStreamState,
	entityId: string,
	json: string,
	now: number,
): boolean {
	const lastAt = state.lastPersistAtByEntity.get(entityId);
	if (lastAt === undefined) return true;
	// A backwards clock must not freeze history forever: treat it as due.
	if (now < lastAt) return true;
	if (now - lastAt < STATE_MIN_PERSIST_INTERVAL_MS) return false;
	const lastJson = state.lastPersistedJsonByEntity.get(entityId);
	return !(lastJson === json && now - lastAt < STATE_DEDUPE_HEARTBEAT_MS);
}

interface StateWrite {
	json: string;
	source: string;
	at: number;
	wantHistory: boolean;
}

/**
 * Writes one latest (+ optional history) pair in a single transaction and
 * returns true when a history row was inserted.
 */
function writeState(
	db: Database,
	deviceId: string,
	entityId: string,
	write: StateWrite,
	state: StateStreamState,
): boolean {
	const tx = transactionFor(db);
	tx(() => {
		prepared(db, UPSERT_LATEST_SQL).run(
			deviceId,
			entityId,
			write.json,
			write.source,
			write.at,
		);
		if (write.wantHistory) {
			prepared(db, INSERT_HISTORY_SQL).run(
				crypto.randomUUID(),
				deviceId,
				entityId,
				write.json,
				write.source,
				write.at,
			);
		}
	});
	if (write.wantHistory) {
		state.lastPersistAtByEntity.set(entityId, write.at);
		state.lastPersistedJsonByEntity.set(entityId, write.json);
		state.stateWriteCount++;
	}
	return write.wantHistory;
}

function cleanupIfDue(
	db: Database,
	deviceId: string,
	state: StateStreamState,
	now: number,
	wroteHistory: boolean,
): void {
	// Only history writes move the counters this decision is based on. A
	// latest-only write must not re-trigger the same trim (the modulo would
	// keep matching while stateWriteCount does not advance).
	if (!wroteHistory) return;
	// Boundary trims also need a minimum 1 s gap, so a burst of exactly 1000
	// writes cannot run the DELETE batches on every row.
	const elapsedOk =
		now < state.lastStateCleanupAt || now - state.lastStateCleanupAt >= 1_000;
	const dueByTime =
		state.stateWriteCount % STATE_CLEANUP_INTERVAL === 0 &&
		(now < state.lastStateCleanupAt ||
			now - state.lastStateCleanupAt >= STATE_CLEANUP_MIN_INTERVAL_MS);
	// A very chatty device also trims on a write-count boundary, so the table
	// cannot grow far past its cap between time-based runs.
	const dueByCount =
		elapsedOk &&
		state.stateWriteCount > 0 &&
		state.stateWriteCount % 1_000 === 0;
	if (!dueByTime && !dueByCount) return;
	state.lastStateCleanupAt = now;
	try {
		pruneStateHistory(db, deviceId, now);
	} catch (error) {
		logger.error(error, "Failed to prune entity state history");
	}
}

/**
 * Persists one user `emitState` call and broadcasts it to watchers.
 *
 * The broadcast happens first, with exactly the pre-existing payload, so the
 * wire contract does not change (an invalid id or one beyond the per-device
 * cap is still seen by live watchers). Persistence is best-effort: an
 * invalid/oversized value or an over-budget write never throws into user code.
 */
export function persistAndBroadcastState(
	db: Database,
	deviceId: string,
	watchers: Set<RuntimeSocket>,
	state: StateStreamState,
	entityId: string,
	value: unknown,
	source = "user",
	now = Date.now(),
): PersistStateResult {
	// Broadcast first: the watch protocol is unchanged for every id and value.
	// Validation below only bounds what gets *persisted* (invalid ids and ids
	// beyond the per-device cap are still seen by live watchers).
	try {
		broadcastToWatchers(watchers, "state", {
			entity_id: entityId,
			value,
			source,
		});
	} catch {
		// A non-serializable value cannot reach watchers (JSON.stringify
		// throws); persistence is skipped below too. Never throw into user code.
	}

	// A non-string id cannot be validated or stored; never let a regex/slice
	// throw into the user's script.
	if (typeof entityId !== "string" || !STATE_ENTITY_ID_REGEX.test(entityId)) {
		logger.debug("emitState not persisted: invalid entity id", { deviceId });
		return { persisted: false, reason: "invalid_entity" };
	}

	const json = encodeValue(value);
	if (json === null) return { persisted: false, reason: "not_serializable" };
	if (Buffer.byteLength(json, "utf8") > STATE_VALUE_MAX_LENGTH) {
		return { persisted: false, reason: "oversized" };
	}

	loadKnownEntities(db, deviceId, state);
	if (!state.knownEntities.has(entityId)) {
		if (state.knownEntities.size >= STATE_MAX_ENTITIES) {
			logger.warn("emitState not persisted: entity limit reached", {
				deviceId,
				limit: STATE_MAX_ENTITIES,
			});
			return { persisted: false, reason: "entity_limit" };
		}
		// Register only once the value is known to be persistable.
		state.knownEntities.add(entityId);
	}

	// Duplicate inside one second: broadcast only. Keeping the original
	// timestamp means a constant value writes at most once per second.
	const lastSeenAt = state.lastSeenAtByEntity.get(entityId);
	const lastSeenJson = state.lastSeenJsonByEntity.get(entityId);
	if (
		lastSeenAt !== undefined &&
		within(now - lastSeenAt, STATE_MIN_PERSIST_INTERVAL_MS) &&
		lastSeenJson === json
	) {
		return { persisted: false, reason: "duplicate" };
	}
	state.lastSeenJsonByEntity.set(entityId, json);
	state.lastSeenAtByEntity.set(entityId, now);

	if (now < state.windowStart || now - state.windowStart >= 1_000) {
		state.windowStart = now;
		state.windowWrites = 0;
	}
	if (state.windowWrites >= STATE_MAX_WRITES_PER_SECOND) {
		// Hard ceiling: hold the newest sample per entity and flush it once the
		// window has moved on. A script with hundreds of entities must not turn
		// the event loop into a write loop.
		state.pendingLatest.set(entityId, {
			json,
			source,
			at: now,
			wantHistory: shouldWriteHistory(state, entityId, json, now),
		});
		scheduleFlush(db, deviceId, state);
		return { persisted: false, reason: "write_budget" };
	}
	state.windowWrites++;

	// This emission supersedes any sample of the same entity still waiting in
	// the trailing flush: writing it directly and then flushing the older one
	// would resurrect a stale value.
	state.pendingLatest.delete(entityId);

	const write: StateWrite = {
		json,
		source,
		at: now,
		wantHistory: shouldWriteHistory(state, entityId, json, now),
	};
	let wroteHistory = false;
	try {
		wroteHistory = writeState(db, deviceId, entityId, write, state);
	} catch (error) {
		logger.error(error, "Failed to persist entity state");
		return { persisted: false, reason: "db_error" };
	}
	cleanupIfDue(db, deviceId, state, now, wroteHistory);
	return { persisted: true, reason: "written", throttled: !wroteHistory };
}

export interface OfflineReadingRow {
	entity_id: string;
	value: number;
	/** Unix time in seconds, by the clock of the board. */
	at: number;
}

/**
 * Adds the readings that a board made while it had no server to the history,
 * with their own time. The board sends a batch again when it did not get the
 * answer, so a reading that is already there is skipped.
 */
export function storeOfflineReadings(
	db: Database,
	deviceId: string,
	state: StateStreamState,
	readings: OfflineReadingRow[],
	now = Date.now(),
): void {
	loadKnownEntities(db, deviceId, state);
	const before = state.stateWriteCount;
	transactionFor(db)(() => {
		for (const { entity_id, value, at } of readings) {
			const createdAt = Math.min(at * 1000, now);
			// Older than what the history keeps, or from a board without a clock.
			if (createdAt < now - STATE_RETENTION_MS) continue;
			if (!state.knownEntities.has(entity_id)) {
				if (state.knownEntities.size >= STATE_MAX_ENTITIES) continue;
				state.knownEntities.add(entity_id);
			}
			const json = JSON.stringify(value);
			const added = prepared(db, INSERT_OFFLINE_SQL).run(
				crypto.randomUUID(),
				deviceId,
				entity_id,
				json,
				"offline",
				createdAt,
			).changes;
			state.stateWriteCount += added;
			prepared(db, UPSERT_LATEST_IF_NEWER_SQL).run(
				deviceId,
				entity_id,
				json,
				"offline",
				createdAt,
			);
		}
	});
	cleanupIfDue(db, deviceId, state, now, state.stateWriteCount > before);
}

function scheduleFlush(
	db: Database,
	deviceId: string,
	state: StateStreamState,
): void {
	if (state.flushTimer) return;
	state.flushTimer = setTimeout(() => {
		state.flushTimer = null;
		try {
			flushPendingState(db, deviceId, state);
		} catch (error) {
			logger.error(error, "Failed to flush pending entity state");
		}
	}, 1_100);
	state.flushTimer.unref?.();
}

/**
 * Flushes samples held back by the write budget. One transaction for the
 * batch; history rows keep the sample time (not the flush time). Exported for
 * tests and for the session's timer.
 */
export function flushPendingState(
	db: Database,
	deviceId: string,
	state: StateStreamState,
	now = Date.now(),
): number {
	if (state.flushTimer) {
		clearTimeout(state.flushTimer);
		state.flushTimer = null;
	}
	if (state.pendingLatest.size === 0) return 0;
	const entries = [...state.pendingLatest.entries()];
	state.pendingLatest.clear();
	state.windowStart = now;
	state.windowWrites = 0;

	// A sample is stale when a newer value for the same entity was accepted
	// (directly or by a later pending write) after it was buffered. Skipping it
	// here is the second line of defence after pendingLatest.delete() on the
	// direct-write path.
	const applied: [string, PendingStateWrite, boolean][] = [];
	let historyRows = 0;
	try {
		const tx = transactionFor(db);
		tx(() => {
			for (const [entityId, write] of entries) {
				const lastAccepted = state.lastSeenAtByEntity.get(entityId) ?? 0;
				if (write.at < lastAccepted) continue;
				prepared(db, UPSERT_LATEST_SQL).run(
					deviceId,
					entityId,
					write.json,
					write.source,
					write.at,
				);
				const wantHistory =
					write.wantHistory ||
					shouldWriteHistory(state, entityId, write.json, write.at);
				if (wantHistory) {
					prepared(db, INSERT_HISTORY_SQL).run(
						crypto.randomUUID(),
						deviceId,
						entityId,
						write.json,
						write.source,
						write.at,
					);
					historyRows++;
				}
				applied.push([entityId, write, wantHistory]);
			}
		});
	} catch (error) {
		logger.error(error, "Failed to flush pending entity state");
		return 0;
	}
	// Only after the COMMIT: an in-memory "persisted" marker must never
	// describe a row that the transaction rolled back.
	for (const [entityId, write, wroteHistory] of applied) {
		if (wroteHistory) {
			state.lastPersistAtByEntity.set(entityId, write.at);
			state.lastPersistedJsonByEntity.set(entityId, write.json);
		}
	}
	state.stateWriteCount += historyRows;
	if (historyRows > 0) cleanupIfDue(db, deviceId, state, now, true);
	return applied.length;
}

// --- retention ---------------------------------------------------------------

const DELETE_BATCH_ROWS = 1_000;

/**
 * Time + per-device overflow pruning in bounded batches (rowid IN (...)
 * LIMIT 1000), so a large trim never holds the connection for long. Called
 * from the hot path at most once a minute / every 1000 writes.
 */
export function pruneStateHistory(
	db: Database,
	deviceId: string,
	now = Date.now(),
	maxBatches = 10,
): number {
	let deleted = 0;
	for (let batch = 0; batch < maxBatches; batch++) {
		const changes = db
			.query(
				`DELETE FROM device_entity_states WHERE rowid IN (
					SELECT rowid FROM device_entity_states
					WHERE device_id = ?1 AND created_at < ?2 LIMIT ${DELETE_BATCH_ROWS}
				)`,
			)
			.run(deviceId, now - STATE_RETENTION_MS).changes;
		deleted += changes;
		if (changes < DELETE_BATCH_ROWS) break;
	}
	for (let batch = 0; batch < maxBatches; batch++) {
		const changes = db
			.query(
				`DELETE FROM device_entity_states WHERE rowid IN (
					SELECT rowid FROM device_entity_states
					WHERE device_id = ?1 AND created_at < (
						SELECT created_at FROM device_entity_states
						WHERE device_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 1 OFFSET ?2
					)
					LIMIT ${DELETE_BATCH_ROWS}
				)`,
			)
			.run(deviceId, STATE_MAX_STORED).changes;
		deleted += changes;
		if (changes < DELETE_BATCH_ROWS) break;
	}
	return deleted;
}

/**
 * Janitor variant: same batches, but yields to the event loop between them
 * (the hourly run can drain more rows without blocking requests).
 */
export async function pruneAllStateHistory(
	db: Database,
	now = Date.now(),
): Promise<number> {
	let deleted = 0;
	for (;;) {
		const changes = db
			.query(
				`DELETE FROM device_entity_states WHERE rowid IN (
					SELECT rowid FROM device_entity_states
					WHERE created_at < ?1 LIMIT ${DELETE_BATCH_ROWS}
				)`,
			)
			.run(now - STATE_RETENTION_MS).changes;
		deleted += changes;
		if (changes < DELETE_BATCH_ROWS) break;
		await Bun.sleep(0);
	}
	return deleted;
}

// --- reads -------------------------------------------------------------------

/** Last-known value per entity, ordered by entity_id. */
export function fetchLatestStates(
	db: Database,
	deviceId: string,
): EntityStateRow[] {
	return db
		.query(
			`SELECT entity_id, value, source, updated_at
			 FROM device_entity_state_latest
			 WHERE device_id = ?1
			 ORDER BY entity_id ASC`,
		)
		.all(deviceId) as EntityStateRow[];
}

export interface StateHistoryOptions {
	since?: number;
	until?: number;
	limit?: number;
	/** Opaque cursor from a previous response (`<created_at>_<id>`). */
	cursor?: string;
}

export interface StateHistoryPage {
	states: EntityStateRow[];
	next_cursor: string | null;
}

/**
 * Parses a state cursor. Returns null for anything malformed or forged; the
 * REST endpoint turns that into 400 `invalid_cursor` instead of silently
 * returning a different page.
 */
export function parseStateCursor(
	cursor: string,
): { createdAt: number; id: string } | null {
	const separator = cursor.indexOf("_");
	if (separator <= 0) return null;
	const raw = cursor.slice(0, separator);
	if (!/^\d+$/.test(raw)) return null;
	const createdAt = Number(raw);
	if (!Number.isSafeInteger(createdAt) || createdAt < 0) return null;
	const id = cursor.slice(separator + 1);
	if (!id || id.length > 64) return null;
	return { createdAt, id };
}

function encodeCursor(row: EntityStateRow): string | null {
	if (row.created_at == null || !row.id) return null;
	return `${row.created_at}_${row.id}`;
}

/**
 * History for one (device, entity), ascending by created_at (chart-ready).
 *
 * Semantics: without `since`/`cursor` the newest N rows are returned (still in
 * ascending order); with `since` rows are read forward from that point. An
 * invalid cursor throws `invalid_cursor` so the endpoint can answer 400.
 */
export function fetchStateHistory(
	db: Database,
	deviceId: string,
	entityId: string,
	opts: StateHistoryOptions = {},
): StateHistoryPage {
	const rawLimit = opts.limit ?? 500;
	const limit = Math.min(
		Math.max(Math.trunc(Number.isFinite(rawLimit) ? rawLimit : 500), 1),
		STATE_HISTORY_MAX_LIMIT,
	);
	const cursor = opts.cursor ? parseStateCursor(opts.cursor) : null;
	if (opts.cursor && !cursor) {
		const error = new Error("Invalid cursor") as Error & { code?: string };
		error.code = "invalid_cursor";
		throw error;
	}
	const wantsNewest = !cursor && opts.since == null;

	if (wantsNewest) {
		// Newest N within the optional `until` bound, returned ascending so a
		// chart can append directly.
		const params: (string | number)[] = [deviceId, entityId];
		let untilClause = "";
		if (opts.until != null) {
			untilClause = "AND created_at <= ?3";
			params.push(opts.until);
		}
		params.push(limit);
		const rows = db
			.query(
				`SELECT id, entity_id, value, source, created_at FROM (
					SELECT id, entity_id, value, source, created_at FROM device_entity_states
					WHERE device_id = ?1 AND entity_id = ?2 ${untilClause}
					ORDER BY created_at DESC, id DESC LIMIT ?${params.length}
				) ORDER BY created_at ASC, id ASC`,
			)
			.all(...params) as EntityStateRow[];
		return { states: rows, next_cursor: null };
	}

	const conditions = ["device_id = ?1", "entity_id = ?2"];
	const params: (string | number)[] = [deviceId, entityId];
	const bind = (value: number | string) => {
		params.push(value);
		return `?${params.length}`;
	};

	if (opts.since != null) conditions.push(`created_at >= ${bind(opts.since)}`);
	if (opts.until != null) conditions.push(`created_at <= ${bind(opts.until)}`);
	if (cursor) {
		const at = bind(cursor.createdAt);
		const id = bind(cursor.id);
		conditions.push(
			`(created_at > ${at} OR (created_at = ${at} AND id > ${id}))`,
		);
	}

	const rows = db
		.query(
			`SELECT id, entity_id, value, source, created_at FROM device_entity_states
			 WHERE ${conditions.join(" AND ")}
			 ORDER BY created_at ASC, id ASC
			 LIMIT ${bind(limit + 1)}`,
		)
		.all(...params) as EntityStateRow[];

	const hasMore = rows.length > limit;
	const page = hasMore ? rows.slice(0, limit) : rows;
	const last = page[page.length - 1];
	return {
		states: page,
		next_cursor: hasMore && last ? encodeCursor(last) : null,
	};
}

/**
 * Best-effort decimation for charts: keeps the LAST real sample in each of at
 * most `target` time buckets. No value is fabricated (no averaging), so the
 * series stays truthful while the payload shrinks.
 */
export function downsampleStates(
	rows: EntityStateRow[],
	target: number,
): EntityStateRow[] {
	if (target < 2 || rows.length <= target) return rows;
	const first = rows[0].created_at ?? 0;
	const last = rows[rows.length - 1].created_at ?? first;
	const span = Math.max(last - first + 1, 1);
	const buckets: EntityStateRow[] = [];
	let currentBucket = -1;
	for (const row of rows) {
		const at = row.created_at ?? first;
		const bucket = Math.min(
			target - 1,
			Math.floor(((at - first) / span) * target),
		);
		if (bucket === currentBucket) {
			buckets[buckets.length - 1] = row;
		} else {
			buckets.push(row);
			currentBucket = bucket;
		}
	}
	return buckets;
}
