import type { DeviceResponse } from "@devicesdk/core";
import {
	type LogLevel,
	STATE_REPLAY_BATCH_SIZE,
	STATE_REPLAY_MAX_BUFFERED_BYTES,
	VALID_LOG_LEVELS,
} from "../foundation/consts";
import type { DeviceContext } from "./deviceContext";
import {
	broadcastToWatchers,
	emitStatusEvent,
	fetchRecentLogs,
	type LogStreamState,
	persistAndBroadcastLog,
	stateFromMessage,
} from "./logStore";
import {
	createStateStreamState,
	disposeStateStream,
	type EntityStateRow,
	fetchLatestStates,
	type OfflineReadingRow,
	persistAndBroadcastState,
	type StateStreamState,
	storeOfflineReadings,
} from "./stateStore";
import type { RuntimeSocket } from "./types";

type StatusEvent = Parameters<typeof emitStatusEvent>[1];

/**
 * Logs, entity states and status of one device: persists them and sends them to
 * the watch WebSockets, including the replay when a watcher attaches.
 */
export class DeviceFeed {
	readonly watchers = new Set<RuntimeSocket>();
	readonly logStream: LogStreamState = {
		logWriteCount: 0,
		lastLogCleanupAt: 0,
	};
	/** Entity-state write bookkeeping (coalescing, dedupe, budget). */
	private readonly stateStream: StateStreamState = createStateStreamState();

	/**
	 * Entities that received a live `emitState` while a watcher's replay is
	 * still in flight. The replay must not overwrite that newer value with an
	 * older persisted one.
	 */
	private liveDuringReplay = new WeakMap<RuntimeSocket, Set<string>>();
	/**
	 * Last pin and temperature readings since the device connected. Kept in
	 * memory only, so that a new watcher starts from the current values.
	 */
	private hardwareStates = new Map<string, EntityStateRow>();

	constructor(
		private readonly context: DeviceContext,
		private readonly status: () => StatusEvent,
	) {}

	/** Sends the current status to every watcher. */
	publishStatus(): void {
		emitStatusEvent(this.watchers, this.status());
	}

	/** Forgets the readings of the previous connection. */
	resetHardwareStates(): void {
		this.hardwareStates.clear();
	}

	persistLog(level: string, message: string): void {
		if (this.context.isDisposed()) return;
		persistAndBroadcastLog(
			this.context.db,
			this.context.deviceId,
			this.watchers,
			this.logStream,
			level,
			message,
		);
	}

	emitState(entityId: string, value: unknown): void {
		if (this.context.isDisposed()) return;
		for (const watcher of this.watchers) {
			this.liveDuringReplay.get(watcher)?.add(entityId);
		}
		persistAndBroadcastState(
			this.context.db,
			this.context.deviceId,
			this.watchers,
			this.stateStream,
			entityId,
			value,
		);
	}

	storeOfflineReadings(readings: OfflineReadingRow[]): void {
		if (this.context.isDisposed()) throw new Error("Device deleted");
		storeOfflineReadings(
			this.context.db,
			this.context.deviceId,
			this.stateStream,
			readings,
		);
	}

	close(userId: string): void {
		for (const ws of this.watchers) {
			if (ws.userId !== userId) continue;
			this.detach(ws);
			try {
				ws.close(1008, "Access removed");
			} catch {
				/* already closed */
			}
		}
	}

	attach(
		ws: RuntimeSocket,
		options: { backfillLimit?: number; backfillLevel?: string },
	): void {
		if (this.context.isDisposed()) {
			try {
				ws.close(1001, "Device deleted");
			} catch {
				/* already closed */
			}
			return;
		}
		this.watchers.add(ws);

		try {
			ws.send(
				JSON.stringify({
					event: "status",
					data: this.status(),
				}),
			);
		} catch (error) {
			this.context.logger.error(
				error,
				"Failed to send initial status to watcher",
			);
		}

		// Last-known entity state replay: a watcher that attaches after the
		// last emission still sees a value. Additive frames (`replay: true`),
		// same protocol as the log backfill. Chunked so a device with many
		// entities cannot monopolize the loop, and skipped for a socket that is
		// not draining (a stalled client must not grow server memory). The log
		// backfill (and its `history_complete`) waits for the replay to finish.
		let rows: ReturnType<typeof fetchLatestStates> = [];
		try {
			rows = this.latestStates();
		} catch (error) {
			this.context.logger.error(error, "Watcher state replay failed");
		}
		const liveSkips = new Set<string>();
		this.liveDuringReplay.set(ws, liveSkips);
		this.sendStateReplay(ws, rows, liveSkips, 0, () => {
			this.liveDuringReplay.delete(ws);
			this.sendLogBackfill(ws, options);
		});
	}

	/** Persisted states plus hardware readings; the newest wins per entity. */
	private latestStates(): EntityStateRow[] {
		const latest = new Map(this.hardwareStates);
		for (const row of fetchLatestStates(
			this.context.db,
			this.context.deviceId,
		)) {
			const reading = latest.get(row.entity_id);
			if (!reading || (reading.updated_at ?? 0) <= (row.updated_at ?? 0)) {
				latest.set(row.entity_id, row);
			}
		}
		return [...latest.values()];
	}

	/** Publishes and returns the pin or temperature reading of a message. */
	publishHardwareState(
		message: DeviceResponse,
	): ReturnType<typeof stateFromMessage> {
		const state = stateFromMessage(message);
		if (!state) return state;
		this.hardwareStates.set(state.entity_id, {
			...state,
			value: JSON.stringify(state.value),
			updated_at: Date.now(),
		});
		for (const watcher of this.watchers) {
			this.liveDuringReplay.get(watcher)?.add(state.entity_id);
		}
		broadcastToWatchers(this.watchers, "state", state);
		return state;
	}

	/** Sends one batch of replay frames, then schedules the next (or `done`). */
	private sendStateReplay(
		ws: RuntimeSocket,
		rows: ReturnType<typeof fetchLatestStates>,
		liveSkips: Set<string>,
		start: number,
		done: () => void,
	): void {
		// The watcher may have closed between batches (the next batch runs in a
		// timer); never send to a socket that is no longer ours.
		if (this.context.isDisposed() || !this.watchers.has(ws)) return;
		const end = Math.min(start + STATE_REPLAY_BATCH_SIZE, rows.length);
		for (let index = start; index < end; index++) {
			const row = rows[index];
			const buffered = (ws as { bufferedAmount?: number }).bufferedAmount;
			if (
				typeof buffered === "number" &&
				buffered > STATE_REPLAY_MAX_BUFFERED_BYTES
			) {
				this.context.logger.warn(
					"Watcher state replay skipped: socket backed up",
					{
						deviceId: this.context.deviceId,
						remaining: rows.length - index,
					},
				);
				done();
				return;
			}
			if (liveSkips.has(row.entity_id)) continue;
			let value: unknown;
			try {
				value = JSON.parse(row.value);
			} catch {
				// Invalid stored JSON: skip the row instead of replaying it
				// double-encoded.
				continue;
			}
			try {
				ws.send(
					JSON.stringify({
						event: "state",
						data: {
							entity_id: row.entity_id,
							value,
							source: row.source,
							updated_at: row.updated_at,
						},
						replay: true,
					}),
				);
			} catch {
				// Client gone; the close handler removes it from the set.
				return;
			}
		}
		if (end < rows.length) {
			setTimeout(() => this.sendStateReplay(ws, rows, liveSkips, end, done), 0);
			return;
		}
		done();
	}

	/** Optional log history backfill (single scan per connect). */
	private sendLogBackfill(
		ws: RuntimeSocket,
		options: { backfillLimit?: number; backfillLevel?: string },
	): void {
		// Reached from a timer after the replay, so the socket may be gone.
		if (
			this.context.isDisposed() ||
			!this.watchers.has(ws) ||
			options.backfillLimit === undefined
		) {
			return;
		}
		const limit = Number.isFinite(options.backfillLimit)
			? Math.min(Math.max(options.backfillLimit, 1), 100)
			: 0;
		if (limit <= 0) return;
		const level =
			options.backfillLevel &&
			VALID_LOG_LEVELS.includes(options.backfillLevel as LogLevel)
				? options.backfillLevel
				: undefined;
		try {
			const { logs } = fetchRecentLogs(this.context.db, this.context.deviceId, {
				limit,
				level,
			});
			// Send oldest first so the client can append in display order.
			for (let i = logs.length - 1; i >= 0; i--) {
				ws.send(JSON.stringify({ event: "log", data: logs[i], replay: true }));
			}
			ws.send(JSON.stringify({ event: "history_complete" }));
		} catch (error) {
			this.context.logger.error(error, "Watcher backfill failed");
		}
	}

	detach(ws: RuntimeSocket): void {
		this.watchers.delete(ws);
	}

	/** Stops the pending writes and closes every watcher. */
	dispose(reason: string): void {
		disposeStateStream(this.stateStream);
		for (const watcher of this.watchers) {
			try {
				watcher.close(1001, reason);
			} catch {
				/* already closed */
			}
		}
		this.watchers.clear();
	}
}
