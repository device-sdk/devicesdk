import type { Database } from "bun:sqlite";
import type {
	CommandResponseTypeMap,
	DeviceCommand,
	DeviceResponse,
	DeviceType,
	FirmwareLimits,
} from "@devicesdk/core";
import { z } from "zod";
import {
	type LogLevel,
	STATE_REPLAY_BATCH_SIZE,
	STATE_REPLAY_MAX_BUFFERED_BYTES,
	VALID_LOG_LEVELS,
	WS_CLOSE_FIRMWARE_TOO_OLD,
	WS_CLOSE_REPLACED,
} from "../foundation/consts";
import {
	commandNotSupportedError,
	type FirmwareCapabilityMatrix,
	matrixFromDeviceRow,
	matrixSupportsCommand,
	matrixToDeviceColumns,
	parseDeviceHandshake,
	unknownCapabilities,
} from "../foundation/firmwareCapabilities";
import type { ServerLogger } from "../foundation/logger";
import { recordDeviceUsage } from "../foundation/usageMetrics";
import type { FsBlobStore } from "../storage/fsBlobStore";
import { runOutsideScriptContext, runWithLogCapture } from "./consoleCapture";
import {
	CRON_STORAGE_KEY,
	type CronStorage,
	earliestFireTime,
	MAX_TIMER_DELAY_MS,
	resolveDueCrons,
} from "./cronDispatch";
import { nextCronTime } from "./cronParser";
import { DeviceKv } from "./deviceKv";
import { LocalDeviceSender } from "./deviceSender";
import {
	broadcastStateFromMessage,
	emitStatusEvent,
	fetchRecentLogs,
	type LogStreamState,
	persistAndBroadcastLog,
} from "./logStore";
import {
	emitSuppressionSummary,
	persistScriptError,
	type ScriptErrorSink,
	type ScriptErrorWindow,
} from "./scriptErrors";
import { type BridgeFn, loadUserWorker } from "./scriptHost";
import {
	createStateStreamState,
	disposeStateStream,
	fetchLatestStates,
	persistAndBroadcastState,
	type StateStreamState,
} from "./stateStore";
import type { DeviceMeta, IUserDeviceWorker, RuntimeSocket } from "./types";

const DeviceMessageSchema = z.object({
	id: z.string().max(64).optional().default(""),
	type: z.string().max(64),
	payload: z.record(z.string(), z.unknown()).optional().default({}),
});

// Storage key for persisted cron schedule state (in device_kv). Uses the
// __internal: prefix which is blocked in kvPut/kvGet/kvDelete so user code
// cannot accidentally corrupt scheduler state.

interface PendingCommand {
	resolve: (value: DeviceResponse) => void;
	reject: (reason?: unknown) => void;
	timeoutId: ReturnType<typeof setTimeout>;
	startedAt: number;
	commandType: string;
}

export interface SessionDeps {
	db: Database;
	scripts: FsBlobStore;
	logger: ServerLogger;
	/** Inter-device RPC dispatcher bound to this session's project scope. */
	makeBridge: (meta: DeviceMeta) => BridgeFn;
	/** connected_seconds accrual interval; overridable for tests. */
	usageTickMs?: number;
}

/**
 * Live state and behavior for one device - the in-process replacement for the
 * per-device Durable Object (BaseDevice). One instance per `${projectId}:
 * ${deviceId}`, created lazily by DeviceHub and kept for the process lifetime.
 *
 * Carried over from the DO: single-live-socket enforcement (WS_CLOSE_REPLACED),
 * the pendingCommands ack map with 5 s timeouts, watcher sockets with log
 * backfill, connection-gated crons with skip-missed-slot semantics, and the
 * per-device KV with the __internal: prefix block.
 *
 * Deleted relative to the DO: hibernation recovery, the alarm-deferred user
 * event queue (existed only because the Worker Loader hangs inside
 * Hibernation-API handlers - in-process we dispatch directly), daily message
 * limits, and Worker Loader stub lifecycle management. Handler ordering is
 * preserved by a per-session FIFO promise chain.
 */
export class DeviceSession {
	private static readonly MAX_PENDING_COMMANDS = 100;
	private static readonly COMMAND_TIMEOUT_MS = 5000;
	/** How often connected_seconds accrues into the usage buckets. */
	private static readonly USAGE_TICK_MS = 60_000;

	readonly projectId: string;
	readonly deviceId: string;

	private deps: SessionDeps;
	private deviceWs: RuntimeSocket | null = null;
	private connectedSince: number | null = null;
	/** Timestamp of the last connected_seconds flush (delta accounting). */
	private lastUsageFlushAt = 0;
	private usageTick: ReturnType<typeof setInterval> | null = null;
	/**
	 * Set by destroy(): the device/project/user was deleted. Every write path
	 * is guarded so an in-flight user handler cannot recreate orphan rows
	 * after the deletion transaction committed.
	 */
	private disposed = false;
	private meta: DeviceMeta | null = null;

	// Last-known firmware handshake values. device_type is sticky (once a
	// device reports it, it is kept), firmwareVersion is replaced by whatever
	// the latest handshake says (null when absent).
	private firmwareInfo: {
		firmwareVersion: string | null;
		deviceType: DeviceType | null;
	} = { firmwareVersion: null, deviceType: null };

	/**
	 * Capability matrix announced by the firmware (F1.3), or null when the
	 * device has never connected with the capabilities handshake. Seeded from
	 * the persisted devices row so command gating also works while offline.
	 */
	private capabilities: FirmwareCapabilityMatrix | null = null;

	/**
	 * Last time a "firmware too old" line was written to device_logs. A device
	 * that keeps reconnecting with old firmware would otherwise flood the log;
	 * one line per device per minute is enough to be actionable.
	 */
	private lastFirmwareRejectionLogAt = 0;

	/**
	 * Whether the socket that is live right now has sent a valid capabilities
	 * handshake. Reset on every attach: the persisted matrix (used for offline
	 * status) must never authorize commands for a reconnected socket that has
	 * not announced itself yet.
	 */
	private handshakeDone = false;
	private static readonly FIRMWARE_REJECTION_LOG_INTERVAL_MS = 60_000;

	private watchers = new Set<RuntimeSocket>();
	private pendingCommands = new Map<string, PendingCommand>();
	private logStream: LogStreamState = { logWriteCount: 0, lastLogCleanupAt: 0 };
	/** Entity-state write bookkeeping (coalescing, dedupe, budget). */
	private stateStream: StateStreamState = createStateStreamState();

	/**
	 * Per-device rate-limit window for user-code errors (F3.6), mirroring the
	 * crash isolation policy: 10 persisted lines per second plus a summary.
	 */
	private errorWindow: ScriptErrorWindow = {
		windowStart: 0,
		count: 0,
		suppressed: 0,
	};

	/** Last recorded user-code error, mirrored on the device row. */
	private lastError: {
		message: string;
		kind: string;
		at: number;
	} | null = null;

	/** Last time a persisted error pushed a status event to watchers. */
	private lastErrorStatusAt = 0;

	/**
	 * Short timer that flushes the suppression summary even if the script
	 * stops throwing right after the rate limit kicked in (no next error would
	 * otherwise open a new window).
	 */
	private suppressionTimer: ReturnType<typeof setTimeout> | null = null;
	private suppressedKind = "script";

	/**
	 * Entities that received a live `emitState` while a watcher's replay is
	 * still in flight. The replay must not overwrite that newer value with an
	 * older persisted one.
	 */
	private liveDuringReplay = new WeakMap<RuntimeSocket, Set<string>>();

	// FIFO chain serializing user-handler dispatch - preserves the ordering
	// guarantee the DO's alarm-drained event queue provided.
	private dispatchChain: Promise<void> = Promise.resolve();

	// Loaded user script, keyed by versionId (version-keyed bundle files make
	// staleness impossible; a deploy bumps versionId → reload).
	private worker: {
		versionId: string;
		instance: IUserDeviceWorker;
	} | null = null;

	private cronTimer: ReturnType<typeof setTimeout> | null = null;

	/** Per-device KV storage with the reserved-key rules (deviceKv.ts). */
	private kv: DeviceKv;

	constructor(projectId: string, deviceId: string, deps: SessionDeps) {
		this.projectId = projectId;
		this.deviceId = deviceId;
		this.deps = deps;
		this.kv = new DeviceKv(deps.db, deviceId, () => this.disposed);
		try {
			const row = deps.db
				.query(
					`SELECT protocol, capabilities, limits, firmware_version, device_type,
					        last_error_message, last_error_kind, last_error_at
					 FROM devices WHERE id = ?1`,
				)
				.get(deviceId) as
				| (Parameters<typeof matrixFromDeviceRow>[0] & {
						last_error_message?: string | null;
						last_error_kind?: string | null;
						last_error_at?: number | null;
				  })
				| null;
			this.capabilities = matrixFromDeviceRow(row);
			if (row) {
				this.firmwareInfo = {
					firmwareVersion: row?.firmware_version ?? null,
					deviceType: (row?.device_type as DeviceType | null) ?? null,
				};
				if (row.last_error_message && row.last_error_at != null) {
					this.lastError = {
						message: row.last_error_message,
						kind: row.last_error_kind ?? "error",
						at: row.last_error_at,
					};
				}
			}
		} catch (err) {
			this.deps.logger.warn("capability matrix load failed (degraded)", {
				deviceId,
				error: (err as Error).message,
			});
		}
	}

	// ---------------------------------------------------------------- device WS

	handleDeviceOpen(ws: RuntimeSocket, meta: DeviceMeta): void {
		if (this.disposed) {
			try {
				ws.close(1001, "Device deleted");
			} catch {
				/* already closed */
			}
			return;
		}
		// Enforce a single live device session. A device that lost power can
		// leave a half-open socket; close it before accepting the replacement
		// so command dispatch never targets a dead connection.
		if (this.deviceWs && this.deviceWs !== ws) {
			// Finalize the outgoing socket before the onClose guard can ignore
			// it: pending commands must fail fast and usage must be accounted.
			this.finalizeOutgoingSocket("Replaced by a new device connection");
			try {
				this.deviceWs.close(
					WS_CLOSE_REPLACED,
					"Replaced by a new device connection",
				);
			} catch {
				/* socket already closing/closed */
			}
		}

		this.deviceWs = ws;
		this.meta = meta;
		this.handshakeDone = false;
		this.connectedSince = Date.now();
		this.lastUsageFlushAt = this.connectedSince;
		this.startUsageTick();

		this.deps.db
			.query(
				"UPDATE devices SET connected = 1, last_connected_at = ?1 WHERE id = ?2",
			)
			.run(this.connectedSince, this.deviceId);

		emitStatusEvent(this.watchers, this.buildStatusEvent());

		// Resume any persisted cron schedule now that a device socket is live
		// again (crons are connection-gated; missed slots are skipped, never
		// caught up). Handshake-independent, mirroring the DO's re-arm-on-accept.
		try {
			this.rearmCronsFromStorage();
		} catch (err) {
			this.deps.logger.warn("Cron re-arm on connect failed (degraded)", {
				deviceId: this.deviceId,
				error: (err as Error).message,
			});
		}
	}

	/**
	 * Validates the mandatory capabilities handshake, persists the matrix and
	 * re-emits the status event. A firmware that does not announce the current
	 * protocol version plus a capability list is rejected (there is no legacy
	 * fallback): the socket is closed with WS_CLOSE_FIRMWARE_TOO_OLD, an
	 * actionable "firmware too old, reflash" line is written to the device log
	 * and the connection is not treated as established.
	 */
	private applyDeviceConnectedPayload(
		ws: RuntimeSocket,
		message: DeviceResponse,
	): boolean {
		const payload =
			(message as DeviceResponse & { payload?: Record<string, unknown> })
				.payload ?? {};
		const result = parseDeviceHandshake(payload);
		if (!result.ok) {
			this.deps.logger.warn("Rejected device handshake", {
				deviceId: this.deviceId,
				code: result.code,
				message: result.message,
			});
			const now = Date.now();
			if (
				now - this.lastFirmwareRejectionLogAt >=
				DeviceSession.FIRMWARE_REJECTION_LOG_INTERVAL_MS
			) {
				this.lastFirmwareRejectionLogAt = now;
				try {
					persistAndBroadcastLog(
						this.deps.db,
						this.deviceId,
						this.watchers,
						this.logStream,
						"error",
						result.message,
					);
				} catch (err) {
					this.deps.logger.warn("handshake rejection log write failed", {
						deviceId: this.deviceId,
						error: (err as Error).message,
					});
				}
			} else {
				this.deps.logger.debug("Firmware rejection log throttled", {
					deviceId: this.deviceId,
				});
			}
			this.rejectFirmware(ws, result.message);
			return false;
		}

		const matrix = result.matrix;
		this.handshakeDone = true;
		const unknown = unknownCapabilities(matrix);
		if (unknown.length > 0) {
			this.deps.logger.warn(
				"Firmware announced commands this server does not know",
				{
					deviceId: this.deviceId,
					unknown,
				},
			);
		}
		this.capabilities = matrix;
		this.firmwareInfo.firmwareVersion = matrix.firmwareVersion;
		this.firmwareInfo.deviceType = matrix.deviceType;

		const columns = matrixToDeviceColumns(matrix);
		try {
			this.deps.db
				.query(
					`UPDATE devices
					 SET firmware_version = ?1, device_type = ?2, protocol = ?3,
					     capabilities = ?4, limits = ?5, updated_at = ?6
					 WHERE id = ?7`,
				)
				.run(
					matrix.firmwareVersion,
					matrix.deviceType,
					columns.protocol,
					columns.capabilities,
					columns.limits,
					Date.now(),
					this.deviceId,
				);
		} catch (err) {
			this.deps.logger.warn("firmware capabilities write failed (degraded)", {
				deviceId: this.deviceId,
				error: (err as Error).message,
			});
		}

		// A successful handshake means the bundle loaded and the script is
		// live: the previous load/handler error is no longer the current state.
		this.clearLastError();

		emitStatusEvent(this.watchers, this.buildStatusEvent());
		return true;
	}

	/**
	 * Drops a connection whose handshake is not acceptable: closes the socket
	 * with the firmware-too-old code, marks the device offline and fails any
	 * pending command. onDeviceDisconnect is not dispatched because
	 * onDeviceConnect never ran for this socket.
	 */
	private rejectFirmware(ws: RuntimeSocket, message: string): void {
		this.finalizeOutgoingSocket("Firmware handshake rejected");
		this.handshakeDone = false;
		if (this.deviceWs === ws) this.deviceWs = null;
		this.connectedSince = null;
		this.clearCronTimer();
		emitStatusEvent(this.watchers, this.buildStatusEvent());
		try {
			this.deps.db
				.query("UPDATE devices SET connected = 0 WHERE id = ?1")
				.run(this.deviceId);
		} catch (err) {
			this.deps.logger.warn("connected=0 write failed (degraded)", {
				deviceId: this.deviceId,
				error: (err as Error).message,
			});
		}
		try {
			ws.close(
				WS_CLOSE_FIRMWARE_TOO_OLD,
				message.slice(0, 120) || "firmware too old: reflash",
			);
		} catch {
			/* socket already closing/closed */
		}
	}

	/** The status payload watchers receive on connect/disconnect/handshake. */
	private buildStatusEvent(): {
		connected: boolean;
		connectedSince: number | null;
		firmwareVersion: string | null;
		deviceType: string | null;
		protocol: number | null;
		capabilities: string[];
		limits: FirmwareLimits | null;
		lastError: { message: string; kind: string; at: number } | null;
	} {
		return {
			connected: this.deviceWs !== null,
			connectedSince: this.connectedSince,
			firmwareVersion: this.firmwareInfo.firmwareVersion,
			deviceType: this.firmwareInfo.deviceType,
			protocol: this.capabilities?.protocol ?? null,
			capabilities: this.capabilities?.capabilities ?? [],
			limits: this.capabilities?.limits ?? null,
			lastError: this.lastError,
		};
	}

	handleDeviceMessage(ws: RuntimeSocket, data: string | ArrayBuffer): void {
		if (this.disposed) return;
		// Stale-socket guard: a replaced connection may still deliver a frame.
		if (ws !== this.deviceWs) return;

		if (typeof data !== "string") {
			this.deps.logger.warn("Received non-string WebSocket data, ignoring");
			return;
		}

		let parsed: ReturnType<typeof DeviceMessageSchema.safeParse>;
		try {
			parsed = DeviceMessageSchema.safeParse(JSON.parse(data));
		} catch (error) {
			this.deps.logger.error(error, "Failed to parse message from device", {
				data,
			});
			return;
		}
		if (!parsed.success) {
			this.deps.logger.warn("Invalid device message", {
				error: parsed.error.message,
			});
			return;
		}
		// Keepalive - never wakes user code (and never counts as usage).
		if (parsed.data.type === "ping") return;
		const message = parsed.data as DeviceResponse;

		this.recordUsage({ messagesIn: 1, bytesIn: data.length });

		try {
			if (message.type === "device_connected") {
				if (!this.applyDeviceConnectedPayload(ws, message)) return;
				this.dispatch(async () => {
					const worker = await this.getWorker();
					await worker.onDeviceConnect();
					await this.initializeCrons(worker);
				}, "onDeviceConnect");
				return;
			}

			// Fan out structured state events to watchers for known hardware
			// messages, alongside pending-command resolution and user dispatch.
			broadcastStateFromMessage(this.watchers, message);

			const pendingCommand = this.pendingCommands.get(message.id);
			if (pendingCommand) {
				clearTimeout(pendingCommand.timeoutId);
				this.pendingCommands.delete(message.id);
				if (message.type === "command_error") {
					pendingCommand.reject(
						new Error(
							`Device error: ${(message.payload as { error?: string }).error}`,
						),
					);
				} else {
					pendingCommand.resolve(message);
				}
			} else {
				this.dispatch(async () => {
					const worker = await this.getWorker();
					await worker.onMessage(message);
				}, "onMessage");
			}
		} catch (error) {
			this.deps.logger.error(error, "Failed to dispatch device message", {
				data,
			});
		}
	}

	handleDeviceClose(ws: RuntimeSocket, code: number, reason: string): void {
		if (ws !== this.deviceWs) return;
		this.handleConnectionLost(
			`WebSocket closed. Code: ${code}, Reason: ${reason}`,
		);
	}

	handleDeviceError(ws: RuntimeSocket, error: unknown): void {
		if (ws !== this.deviceWs) return;
		this.handleConnectionLost(`WebSocket error: ${error}`);
	}

	private finalizeOutgoingSocket(reason: string): void {
		this.clearUsageTick();

		const connectedSince = this.connectedSince;
		if (connectedSince !== null) {
			// Final flush of the elapsed delta since the last tick. Delta-based
			// (not absolute) so sub-second carry never double-counts.
			const elapsed = Math.floor((Date.now() - this.lastUsageFlushAt) / 1000);
			if (elapsed > 0) {
				this.recordUsage({ connectedSeconds: elapsed });
			}
		}

		for (const [, command] of this.pendingCommands) {
			clearTimeout(command.timeoutId);
			command.reject(new Error(reason));
		}
		this.pendingCommands.clear();
	}

	/**
	 * Periodic connected_seconds accrual: flush the elapsed delta into the
	 * bucket current at tick time, so a long session spreads across buckets
	 * instead of dumping everything into the teardown bucket, and so the value
	 * survives a crash (persisted long before disconnect). The anchor advances
	 * by whole seconds only; the sub-second remainder carries over.
	 */
	private startUsageTick(): void {
		this.clearUsageTick();
		const sessionSince = this.connectedSince;
		this.usageTick = setInterval(() => {
			// Stale-callback guard: a tick from a previous connection that was
			// already queued when the session was replaced must not flush into
			// the new session.
			if (this.deviceWs === null || this.connectedSince !== sessionSince) {
				return;
			}
			const now = Date.now();
			const elapsed = Math.floor((now - this.lastUsageFlushAt) / 1000);
			if (elapsed <= 0) return;
			this.recordUsage({ connectedSeconds: elapsed });
			this.lastUsageFlushAt += elapsed * 1000;
		}, this.deps.usageTickMs ?? DeviceSession.USAGE_TICK_MS);
		this.usageTick.unref();
	}

	private clearUsageTick(): void {
		if (this.usageTick) {
			clearInterval(this.usageTick);
			this.usageTick = null;
		}
	}

	private handleConnectionLost(reason: string): void {
		this.finalizeOutgoingSocket(reason);
		this.handshakeDone = false;
		this.deviceWs = null;
		this.connectedSince = null;

		// Cost/contract guard: crons only fire while a device is connected.
		// The schedule stays persisted; reconnect re-arms it.
		this.clearCronTimer();

		emitStatusEvent(this.watchers, this.buildStatusEvent());

		try {
			this.deps.db
				.query("UPDATE devices SET connected = 0 WHERE id = ?1")
				.run(this.deviceId);
		} catch (err) {
			this.deps.logger.warn("connected=0 write failed (degraded)", {
				deviceId: this.deviceId,
				error: (err as Error).message,
			});
		}

		this.dispatch(async () => {
			const worker = await this.getWorker();
			await worker.onDeviceDisconnect();
		}, "onDeviceDisconnect");
	}

	private recordUsage(
		delta: Omit<
			Parameters<typeof recordDeviceUsage>[1],
			"deviceId" | "projectId"
		>,
	): void {
		if (this.disposed) return;
		recordDeviceUsage(this.deps.db, {
			deviceId: this.deviceId,
			projectId: this.projectId,
			...delta,
		});
	}

	// -------------------------------------------------------------- dispatching

	/**
	 * Serializes user-handler invocations per device (FIFO). Errors are logged
	 * and never break the chain. Console output inside the handler is captured
	 * into device logs.
	 */
	private dispatch(fn: () => Promise<void>, label: string): void {
		this.dispatchChain = this.dispatchChain
			.then(() => {
				if (this.disposed) return;
				return runWithLogCapture(this, fn);
			})
			.catch((error) => {
				this.recordUserError(label, error);
				this.deps.logger.error(error, `Error in user worker ${label}`, {
					deviceId: this.deviceId,
				});
			});
	}

	/**
	 * Persists a user-code failure to device_logs and the device row, then
	 * pushes a status event so attached watchers see `lastError` without
	 * waiting for a reconnect. Rate limited in persistScriptError. Never
	 * throws: this runs inside the dispatch chain's catch, and a second failure
	 * there would become an unhandled rejection.
	 */
	private recordUserError(label: string, error: unknown): void {
		if (this.disposed) return;
		try {
			const code = (error as { code?: unknown } | null)?.code;
			const kind = code === "script_load_failed" ? "load" : label;
			const now = Date.now();
			const result = persistScriptError(this.errorSink(), kind, error, now);
			if (result.suppressed) {
				this.suppressedKind = kind;
				this.scheduleSuppressionSummary(now);
				return;
			}
			if (!result.persisted) return;
			if (result.lastErrorStored) {
				const changed =
					this.lastError === null ||
					this.lastError.kind !== kind ||
					this.lastError.message !== result.message;
				this.lastError = { message: result.message, kind, at: now };
				// Only push a status event when watchers would actually see a
				// different lastError; a script repeating the same failure must
				// not emit one status frame per error.
				if (changed && now - this.lastErrorStatusAt >= 1_000) {
					this.lastErrorStatusAt = now;
					emitStatusEvent(this.watchers, this.buildStatusEvent());
				}
			}
		} catch (failure) {
			this.deps.logger.warn("Failed to record user script error", {
				deviceId: this.deviceId,
				error: failure instanceof Error ? failure.message : "unknown",
			});
		}
	}

	private errorSink(): ScriptErrorSink {
		return {
			db: this.deps.db,
			deviceId: this.deviceId,
			watchers: this.watchers,
			logStream: this.logStream,
			window: this.errorWindow,
			redactPrefixes: [this.deps.scripts.rootDir()],
		};
	}

	/**
	 * Schedules the "N suppressed" summary for when the current 1 s window
	 * ends. One timer per session; a second suppressed error reuses it.
	 */
	private scheduleSuppressionSummary(now: number): void {
		if (this.suppressionTimer) return;
		const delay = Math.max(0, this.errorWindow.windowStart + 1_000 - now) + 50;
		this.suppressionTimer = setTimeout(() => {
			this.suppressionTimer = null;
			if (this.disposed) return;
			try {
				emitSuppressionSummary(this.errorSink(), this.suppressedKind);
			} catch {
				// Best-effort summary.
			}
		}, delay);
		this.suppressionTimer.unref?.();
	}

	/**
	 * Clears the stored last error after a successful capabilities handshake:
	 * the script that failed is now loaded and running, so the previous error
	 * is stale. Watchers see the cleared value in the status event.
	 */
	clearLastError(): void {
		if (!this.lastError) return;
		this.lastError = null;
		try {
			this.deps.db
				.query(
					`UPDATE devices
					 SET last_error_message = NULL, last_error_kind = NULL, last_error_at = NULL
					 WHERE id = ?1`,
				)
				.run(this.deviceId);
		} catch (error) {
			this.deps.logger.warn("last_error clear failed (degraded)", {
				deviceId: this.deviceId,
				error: (error as Error).message,
			});
		}
		emitStatusEvent(this.watchers, this.buildStatusEvent());
	}

	/** Awaitable view of the dispatch chain (used by RPC + command endpoints). */
	flushDispatch(): Promise<void> {
		return this.dispatchChain.then(
			() => undefined,
			() => undefined,
		);
	}

	private async getWorker(): Promise<IUserDeviceWorker> {
		const meta = this.meta;
		if (!meta) {
			throw new Error("Device has not connected yet - no script metadata");
		}
		return this.getWorkerForMeta(meta);
	}

	private async getWorkerForMeta(meta: DeviceMeta): Promise<IUserDeviceWorker> {
		if (this.worker?.versionId === meta.versionId) {
			return this.worker.instance;
		}

		const scriptKey = `${meta.userId}/${meta.projectSlug}/${meta.deviceSlug}/${meta.versionId}.js`;
		const scriptPath = this.deps.scripts.filePath(scriptKey);

		const sender = new LocalDeviceSender(this);
		let instance: IUserDeviceWorker;
		try {
			instance = await loadUserWorker({
				scriptPath,
				entrypointName: meta.entrypointName,
				sender,
				bridge: this.deps.makeBridge(meta),
				getEnvVars: () => this.readEnvVars(meta.projectId),
			});
		} catch (error) {
			// Tag import/export failures so the error is recorded as `load`
			// (F3.6) instead of the caller's handler label.
			const wrapped = error instanceof Error ? error : new Error(String(error));
			(wrapped as Error & { code?: string }).code = "script_load_failed";
			throw wrapped;
		}

		this.worker = { versionId: meta.versionId, instance };
		if (!this.meta) this.meta = meta;
		return instance;
	}

	private readEnvVars(projectId: string): Record<string, string> {
		const rows = this.deps.db
			.query("SELECT key, value FROM project_env_vars WHERE project_id = ?1")
			.all(projectId) as { key: string; value: string }[];
		return Object.fromEntries(rows.map((r) => [r.key, r.value]));
	}

	// ------------------------------------------------------------ command path

	sendCommandWithoutAck(command: DeviceCommand): void {
		if (!this.deviceWs) {
			throw new Error("Device not connected");
		}
		const serialized = JSON.stringify(command);
		this.deviceWs.send(serialized);
		this.recordUsage({ messagesOut: 1, bytesOut: serialized.length });
	}

	sendCommandAndWaitForResponse<C extends DeviceCommand>(
		command: C,
	): Promise<CommandResponseTypeMap[C["type"]]> {
		return new Promise((resolve, reject) => {
			if (!this.deviceWs) {
				return reject(new Error("No active session"));
			}
			try {
				this.assertCommandSupported(command.type);
			} catch (error) {
				return reject(error);
			}
			if (this.pendingCommands.size >= DeviceSession.MAX_PENDING_COMMANDS) {
				return reject(new Error("Too many pending commands"));
			}

			const startedAt = Date.now();
			const timeoutId = runOutsideScriptContext(() =>
				setTimeout(() => {
					this.pendingCommands.delete(command.id);
					reject(
						new Error(
							`Timeout: No response from device for command '${command.type}' with id '${command.id}' within 5 seconds.`,
						),
					);
				}, DeviceSession.COMMAND_TIMEOUT_MS),
			);

			this.pendingCommands.set(command.id, {
				resolve: resolve as (value: DeviceResponse) => void,
				reject,
				timeoutId,
				startedAt,
				commandType: command.type,
			});

			try {
				const serialized = JSON.stringify(command);
				this.deviceWs.send(serialized);
				this.recordUsage({ messagesOut: 1, bytesOut: serialized.length });
			} catch (error) {
				clearTimeout(timeoutId);
				this.pendingCommands.delete(command.id);
				reject(error);
			}
		});
	}

	// --------------------------------------------------- REST endpoint surface

	async getConnectionStatus(): Promise<{
		connected: boolean;
		connectedSince: number | null;
		firmwareVersion: string | null;
		deviceType: string | null;
		protocol: number | null;
		capabilities: string[];
		limits: FirmwareLimits | null;
		lastError: { message: string; kind: string; at: number } | null;
	}> {
		return {
			connected: this.deviceWs !== null,
			connectedSince: this.deviceWs ? this.connectedSince : null,
			firmwareVersion: this.firmwareInfo.firmwareVersion,
			deviceType: this.firmwareInfo.deviceType,
			protocol: this.capabilities?.protocol ?? null,
			capabilities: this.capabilities?.capabilities ?? [],
			limits: this.capabilities?.limits ?? null,
			lastError: this.lastError,
		};
	}

	/** Last-known firmware handshake values (used by the command sender). */
	getFirmwareInfo(): {
		firmwareVersion: string | null;
		deviceType: string | null;
	} {
		return this.firmwareInfo;
	}

	/** Capability matrix announced by the firmware, or null if never seen. */
	getFirmwareCapabilities(): FirmwareCapabilityMatrix | null {
		return this.capabilities;
	}

	/**
	 * Throws an actionable `command_not_supported` error when the firmware did
	 * not announce the command. Called before any frame is written, so callers
	 * fail fast instead of waiting out the 5 second ack timeout.
	 */
	assertCommandSupported(commandType: DeviceCommand["type"]): void {
		if (!this.handshakeDone) {
			const error = new Error(
				"Device is connected but has not completed the firmware handshake.",
			) as Error & { code?: string; hint?: string; docs?: string };
			error.code = "handshake_incomplete";
			error.hint =
				"Wait for the device to send device_connected; if it never does, reflash it with the current firmware release (devicesdk flash <device>).";
			throw error;
		}
		if (matrixSupportsCommand(this.capabilities, commandType)) return;
		const details = commandNotSupportedError(this.capabilities, commandType);
		const error = new Error(details.message) as Error & {
			code?: string;
			hint?: string;
			docs?: string;
		};
		error.code = details.code;
		error.hint = details.hint;
		error.docs = details.docs;
		throw error;
	}

	async handleCommand(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }> {
		if (!this.deviceWs) {
			return { status: 503, body: "Device not connected" };
		}
		if (!this.handshakeDone) {
			// The socket is open but this connection never announced its
			// capabilities (old firmware, a client speaking the wrong protocol,
			// or a reconnect that skipped device_connected). The persisted
			// matrix is for status display only and must not authorize frames.
			return {
				status: 503,
				body: JSON.stringify({
					success: false,
					error:
						"Device is connected but has not completed the firmware handshake.",
					code: "handshake_incomplete",
					hint: "Wait for the device to reconnect and send device_connected; if it never does, reflash it with the current firmware release (devicesdk flash <device>).",
				}),
			};
		}
		try {
			this.assertCommandSupported(command.type);
		} catch (error) {
			const details = error as Error & {
				code?: string;
				hint?: string;
				docs?: string;
			};
			return {
				status: 400,
				body: JSON.stringify({
					success: false,
					error: details.message,
					code: details.code,
					hint: details.hint,
					docs: details.docs,
				}),
			};
		}
		const fullCommand = {
			...command,
			id: crypto.randomUUID(),
		} as DeviceCommand;
		try {
			const response = await this.sendCommandAndWaitForResponse(fullCommand);
			return { status: 200, body: JSON.stringify(response) };
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : "An unknown error occurred";
			const isTimeout = errorMessage.toLowerCase().includes("timeout");
			return { status: isTimeout ? 504 : 500, body: errorMessage };
		}
	}

	async triggerRebootForDeploy(): Promise<{
		rebooted: boolean;
		reason: string;
	}> {
		if (!this.deviceWs) {
			return { rebooted: false, reason: "Device not connected" };
		}
		try {
			this.assertCommandSupported("reboot");
		} catch (error) {
			return { rebooted: false, reason: (error as Error).message };
		}
		try {
			const rebootCommand: DeviceCommand = {
				id: crypto.randomUUID(),
				type: "reboot",
				payload: {},
			};
			// Don't close the WebSocket - the device reboots and the connection
			// drops naturally. A close frame in the same TCP segment as the
			// reboot command hard-faults the Pico (tcp_close inside lwIP recv).
			this.deviceWs.send(JSON.stringify(rebootCommand));
			return { rebooted: true, reason: "Reboot command sent" };
		} catch (error) {
			return {
				rebooted: false,
				reason: `Failed to send reboot: ${(error as Error).message}`,
			};
		}
	}

	// -------------------------------------------------------- inter-device RPC

	async handleRemoteCall(request: {
		methodName: string;
		args: unknown[];
		callDepth: number;
		scriptMeta: DeviceMeta;
	}): Promise<unknown> {
		// Use the live connection's meta when present (same script identity);
		// otherwise the bridge-provided meta lets a never-connected device
		// still serve RPC, matching the deployed-script source of truth.
		const meta = this.meta ?? request.scriptMeta;
		// Load the worker inside the capture scope too: a top-level module
		// error (or constructor throw) during an RPC is script code and must be
		// attributed to this device instead of escaping as a server error.
		return runWithLogCapture(this, async () => {
			try {
				const worker = await this.getWorkerForMeta(meta);
				return await worker.callMethod(
					request.methodName,
					request.args,
					request.callDepth,
				);
			} catch (error) {
				// A remote method that throws (or fails to load) is this device's
				// error: persist it here, then let the caller see the rejection.
				this.recordUserError("rpc", error);
				throw error;
			}
		});
	}

	// ------------------------------------------------------------- watcher WS

	attachWatcher(
		ws: RuntimeSocket,
		options: { backfillLimit?: number; backfillLevel?: string },
	): void {
		if (this.disposed) {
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
					data: this.buildStatusEvent(),
				}),
			);
		} catch (error) {
			this.deps.logger.error(error, "Failed to send initial status to watcher");
		}

		// Last-known entity state replay: a watcher that attaches after the
		// last emission still sees a value. Additive frames (`replay: true`),
		// same protocol as the log backfill. Chunked so a device with many
		// entities cannot monopolize the loop, and skipped for a socket that is
		// not draining (a stalled client must not grow server memory). The log
		// backfill (and its `history_complete`) waits for the replay to finish.
		let rows: ReturnType<typeof fetchLatestStates> = [];
		try {
			rows = fetchLatestStates(this.deps.db, this.deviceId);
		} catch (error) {
			this.deps.logger.error(error, "Watcher state replay failed");
		}
		const liveSkips = new Set<string>();
		this.liveDuringReplay.set(ws, liveSkips);
		this.sendStateReplay(ws, rows, liveSkips, 0, () => {
			this.liveDuringReplay.delete(ws);
			this.sendLogBackfill(ws, options);
		});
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
		if (this.disposed || !this.watchers.has(ws)) return;
		const end = Math.min(start + STATE_REPLAY_BATCH_SIZE, rows.length);
		for (let index = start; index < end; index++) {
			const buffered = (ws as { bufferedAmount?: number }).bufferedAmount;
			if (
				typeof buffered === "number" &&
				buffered > STATE_REPLAY_MAX_BUFFERED_BYTES
			) {
				this.deps.logger.warn(
					"Watcher state replay skipped: socket backed up",
					{
						deviceId: this.deviceId,
						remaining: rows.length - index,
					},
				);
				done();
				return;
			}
			const row = rows[index];
			// A live emission for this entity already overtook the replay.
			if (liveSkips.has(row.entity_id)) continue;
			let value: unknown;
			try {
				value = JSON.parse(row.value);
			} catch {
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
			this.disposed ||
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
			const { logs } = fetchRecentLogs(this.deps.db, this.deviceId, {
				limit,
				level,
			});
			// Send oldest first so the client can append in display order.
			for (let i = logs.length - 1; i >= 0; i--) {
				ws.send(JSON.stringify({ event: "log", data: logs[i], replay: true }));
			}
			ws.send(JSON.stringify({ event: "history_complete" }));
		} catch (error) {
			this.deps.logger.error(error, "Watcher backfill failed");
		}
	}

	detachWatcher(ws: RuntimeSocket): void {
		this.watchers.delete(ws);
	}

	/**
	 * Permanently tears down a session for a device that no longer exists.
	 * Does NOT dispatch onDeviceDisconnect: the script is gone, and running
	 * more user code after the deletion is exactly what this prevents.
	 * In-flight handlers may still be running; every write path checks
	 * `disposed` so they cannot recreate logs/KV/usage rows.
	 */
	destroy(): void {
		if (this.disposed) return;
		this.disposed = true;

		this.clearCronTimer();
		this.clearUsageTick();
		disposeStateStream(this.stateStream);
		if (this.suppressionTimer) {
			clearTimeout(this.suppressionTimer);
			this.suppressionTimer = null;
		}
		this.dispatchChain = Promise.resolve();

		const closeSocket = (ws: RuntimeSocket | null) => {
			if (!ws) return;
			try {
				ws.close(1001, "Device deleted");
			} catch {
				/* already closed */
			}
		};

		for (const [, command] of this.pendingCommands) {
			clearTimeout(command.timeoutId);
			command.reject(new Error("Device deleted"));
		}
		this.pendingCommands.clear();

		closeSocket(this.deviceWs);
		this.deviceWs = null;
		this.connectedSince = null;

		for (const watcher of this.watchers) closeSocket(watcher);
		this.watchers.clear();
	}

	// ------------------------------------------------------------ logs + state

	persistLog(level: string, message: string): void {
		if (this.disposed) return;
		persistAndBroadcastLog(
			this.deps.db,
			this.deviceId,
			this.watchers,
			this.logStream,
			level,
			message,
		);
	}

	emitState(entityId: string, value: unknown): void {
		if (this.disposed) return;
		for (const watcher of this.watchers) {
			this.liveDuringReplay.get(watcher)?.add(entityId);
		}
		persistAndBroadcastState(
			this.deps.db,
			this.deviceId,
			this.watchers,
			this.stateStream,
			entityId,
			value,
		);
	}

	// ----------------------------------------------------------------- user KV

	async kvGet<T = unknown>(key: string): Promise<T | undefined> {
		if (this.disposed) return undefined;
		return this.kv.get<T>(key);
	}

	async kvPut<T>(key: string, value: T): Promise<void> {
		if (this.disposed) return;
		this.kv.put(key, value);
	}

	async kvDelete(key: string): Promise<boolean> {
		if (this.disposed) return false;
		return this.kv.remove(key);
	}

	// ------------------------------------------------------------------- crons

	/**
	 * Reads the user script's cron definitions, persists the schedule, and arms
	 * the timer. Called after onDeviceConnect. Preserves nextFireAt for
	 * unchanged entries so a reconnect doesn't push a near-due cron out by a
	 * full period; a fire time in the past (slot elapsed while offline) is
	 * recomputed to the next occurrence - missed slots are skipped, never
	 * caught up (documented contract).
	 */
	private async initializeCrons(worker: IUserDeviceWorker): Promise<void> {
		const crons = await worker.getCrons();
		if (this.disposed) return;

		if (!crons || Object.keys(crons).length === 0) {
			this.kv.internalRemove(CRON_STORAGE_KEY);
			this.clearCronTimer();
			return;
		}

		const now = Date.now();
		const existing = this.kv.internalGet<CronStorage>(CRON_STORAGE_KEY) ?? {};
		const storage: CronStorage = {};

		for (const [name, expr] of Object.entries(crons)) {
			try {
				const prev = existing[name];
				const nextFireAt =
					prev && prev.cron === expr && prev.nextFireAt > now
						? prev.nextFireAt
						: nextCronTime(expr, now);
				storage[name] = { cron: expr, nextFireAt };
			} catch (err) {
				this.deps.logger.warn("Invalid cron expression", {
					name: name.slice(0, 64),
					error: (err as Error).message,
				});
			}
		}

		if (Object.keys(storage).length === 0) {
			this.kv.internalRemove(CRON_STORAGE_KEY);
			this.clearCronTimer();
			return;
		}

		this.kv.internalPut(CRON_STORAGE_KEY, storage);
		this.armCronTimer(earliestFireTime(storage));
	}

	/**
	 * Re-arm the cron timer from the persisted schedule, independent of the
	 * device_connected handshake (a transport-level reconnect may not re-send
	 * it). Past fire times are recomputed so missed slots are skipped.
	 */
	private rearmCronsFromStorage(): void {
		const schedules = this.kv.internalGet<CronStorage>(CRON_STORAGE_KEY);
		if (!schedules || Object.keys(schedules).length === 0) return;

		const now = Date.now();
		let changed = false;
		for (const [name, entry] of Object.entries(schedules)) {
			if (entry.nextFireAt <= now) {
				try {
					schedules[name] = {
						cron: entry.cron,
						nextFireAt: nextCronTime(entry.cron, now),
					};
					changed = true;
				} catch {
					// Invalid expression - resolveDueCrons drops it on next fire.
				}
			}
		}
		if (changed) {
			this.kv.internalPut(CRON_STORAGE_KEY, schedules);
		}
		this.armCronTimer(earliestFireTime(schedules));
	}

	private armCronTimer(target: number): void {
		if (this.disposed) return;
		this.clearCronTimer();
		if (!Number.isFinite(target)) return;
		const delay = Math.min(
			Math.max(target - Date.now(), 0),
			MAX_TIMER_DELAY_MS,
		);
		this.cronTimer = runOutsideScriptContext(() =>
			setTimeout(() => {
				this.cronTimer = null;
				if (Date.now() < target) {
					// Long-delay hop (target beyond the 32-bit timer ceiling).
					this.armCronTimer(target);
					return;
				}
				this.onCronTimerFire();
			}, delay),
		);
	}

	private clearCronTimer(): void {
		if (this.cronTimer) {
			clearTimeout(this.cronTimer);
			this.cronTimer = null;
		}
	}

	private onCronTimerFire(): void {
		// Connection gate - disconnect cleared the timer, but guard anyway.
		if (!this.deviceWs) return;

		this.dispatch(async () => {
			// The timer may have fired while connected but only now reach the
			// front of the FIFO chain, after the device went offline. Re-check
			// here - the fire is skipped and the persisted schedule is left
			// stale so the reconnect path (rearmCronsFromStorage) recomputes
			// and skips the missed slot, never catching up.
			if (!this.deviceWs) return;

			const schedules = this.kv.internalGet<CronStorage>(CRON_STORAGE_KEY);
			if (!schedules || Object.keys(schedules).length === 0) return;

			const worker = await this.getWorker();
			const now = Date.now();

			// Use the script's current cron definitions so added/removed/changed
			// crons apply without a reconnect; fall back to stored expressions.
			let currentCrons: Record<string, string>;
			try {
				currentCrons = await worker.getCrons();
				if (!currentCrons || Object.keys(currentCrons).length === 0) {
					currentCrons = Object.fromEntries(
						Object.entries(schedules).map(([name, e]) => [name, e.cron]),
					);
				}
			} catch {
				currentCrons = Object.fromEntries(
					Object.entries(schedules).map(([name, e]) => [name, e.cron]),
				);
			}

			let due: string[];
			let updated: CronStorage;
			try {
				({ due, updated } = resolveDueCrons(
					schedules,
					currentCrons,
					now,
					nextCronTime,
				));
			} catch (err) {
				// Invalid cron expression - reschedule without advancing so no
				// firings are permanently lost; the script can be redeployed.
				this.deps.logger.error(
					err,
					"Error resolving due crons - rescheduling",
					{
						deviceId: this.deviceId,
					},
				);
				this.armCronTimer(Math.max(now + 60_000, earliestFireTime(schedules)));
				return;
			}

			if (due.length > 0) {
				this.recordUsage({ cronFires: due.length });
			}

			for (const name of due) {
				try {
					await worker.onCron(name);
				} catch (error) {
					this.recordUserError("onCron", error);
					this.deps.logger.error(error, "Error in user worker onCron", {
						cronName: name.slice(0, 64),
						deviceId: this.deviceId,
					});
				}
			}

			if (this.disposed) return;

			if (Object.keys(updated).length > 0) {
				this.kv.internalPut(CRON_STORAGE_KEY, updated);
				// Only re-arm while connected: a disconnect mid-dispatch must
				// not leave a live timer. The reconnect path re-arms from the
				// persisted schedule.
				if (!this.deviceWs) return;
				this.armCronTimer(earliestFireTime(updated));
			} else {
				this.kv.internalRemove(CRON_STORAGE_KEY);
			}
		}, "onCron");
	}
}
