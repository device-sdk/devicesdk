import type { Database } from "bun:sqlite";
import { pathToFileURL } from "node:url";
import {
	type DeviceCommand,
	type DeviceCommandType,
	type DeviceResponse,
	type DeviceType,
	type FirmwareLimits,
	type FirmwareTelemetry,
	WS_MAX_PAYLOAD_BYTES,
} from "@devicesdk/core";
import type { EngineBridge } from "@devicesdk/core/engine";
import {
	assertUserKey,
	CRON_STORAGE_KEY,
	DEFAULT_COMMAND_TIMEOUT_MS,
	DEFAULT_MAX_PENDING_COMMANDS,
	DeviceEngine,
	type EngineStorage,
	type EngineTransport,
	INTERNAL_KEY_PREFIX,
	loadEntrypoint,
	MAX_TIMER_DELAY_MS,
	parseKvValue,
	serializeKvValue,
} from "@devicesdk/core/engine";
import { z } from "zod";
import type { AlertSink } from "../alerts/service";
import {
	type LogLevel,
	STATE_REPLAY_BATCH_SIZE,
	STATE_REPLAY_MAX_BUFFERED_BYTES,
	VALID_LOG_LEVELS,
	WS_CLOSE_FIRMWARE_TOO_OLD,
	WS_CLOSE_REPLACED,
} from "../foundation/consts";
import { decryptEnvValue } from "../foundation/envSecrets";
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
import {
	activeOtaAttempt,
	attemptByNonce,
	markOtaAttempt,
	OTA_ROLLBACK_INFER_QUIET_MS,
	type OtaAttemptRow,
	rolledBackOtaAttempt,
} from "../foundation/otaAttempts";
import { installScriptLoader } from "../foundation/scriptLoader";
import { recordDeviceUsage } from "../foundation/usageMetrics";
import type { FsBlobStore } from "../storage/fsBlobStore";
import {
	runOutsideScriptContext,
	type ServerEngineSink,
} from "./consoleCapture";
import {
	cronRearmTarget,
	engineLogger,
	SqliteEngineStorage,
} from "./engineAdapters";
import {
	broadcastToWatchers,
	emitStatusEvent,
	fetchRecentLogs,
	type LogStreamState,
	persistAndBroadcastLog,
	stateFromMessage,
} from "./logStore";
import {
	describeScriptError,
	emitSuppressionSummary,
	persistScriptError,
	type ScriptErrorSink,
	type ScriptErrorWindow,
} from "./scriptErrors";
import {
	createStateStreamState,
	disposeStateStream,
	type EntityStateRow,
	fetchLatestStates,
	persistAndBroadcastState,
	type StateStreamState,
} from "./stateStore";
import type { DeviceMeta, RuntimeSocket } from "./types";

class EngineConnectTimeoutError extends Error {
	readonly code = "engine_connect_timeout";
	constructor() {
		super("Device connect handler did not finish within 5 seconds");
		this.name = "EngineConnectTimeoutError";
	}
}

const DeviceMessageSchema = z.object({
	id: z.string().max(64).optional().default(""),
	type: z.string().max(64),
	payload: z.record(z.string(), z.unknown()).optional().default({}),
});

// The handshake parser owns payload validation (including null/array payloads
// rejected as firmware_too_old); the transport envelope must not reject them
// before the shared validator can emit the standard rejection code/message.
const DeviceConnectedMessageSchema = z.object({
	id: z.string().max(64).optional().default(""),
	type: z.literal("device_connected"),
	payload: z.unknown().optional().default({}),
});

export interface SessionDeps {
	db: Database;
	scripts: FsBlobStore;
	logger: ServerLogger;
	/** Key for decrypting secret project env vars (derived from apiTokenSecret). */
	apiTokenSecret?: string;
	/** Inter-device RPC dispatcher bound to this session's project scope. */
	makeBridge: (meta: DeviceMeta) => EngineBridge;
	/** Receives online/offline/script-error events for outbound alerts. */
	alerts?: AlertSink;
	/** connected_seconds accrual interval; overridable for tests. */
	usageTickMs?: number;
}

/**
 * Live state and behavior for one device. The user-script semantics (FIFO,
 * cron schedule, RPC depth, console capture, command ids/timeouts) live in the
 * shared DeviceEngine; this class keeps the server-specific transport and
 * lifecycle: WebSocket handshake, single live socket, watchers/backfill,
 * SQLite persistence (logs, state, errors, usage), destroy/dispose.
 */
export class DeviceSession {
	/** How often connected_seconds accrues into the usage buckets. */
	private static readonly USAGE_TICK_MS = 60_000;
	/**
	 * Upper bound for waiting on a handshake's engine connect. A user
	 * onDeviceConnect that never resolves must not hang REST/MCP commands or
	 * block subsequent handshakes forever; the transport stays usable.
	 */
	private static readonly ENGINE_READY_TIMEOUT_MS = 5_000;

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
	/**
	 * Last pin and temperature readings since the device connected. Kept in
	 * memory only, so that a new watcher starts from the current values.
	 */
	private hardwareStates = new Map<string, EntityStateRow>();

	/** Shared engine for the current script version (null before first load). */
	private engine: DeviceEngine | null = null;
	private engineVersionId: string | null = null;
	private enginePromise: Promise<DeviceEngine> | null = null;
	/** A connect transition is in flight (collapses queued handshakes). */
	private connectInFlight = false;
	/** Resolves after the handshake's engine connect; orders early messages. */
	private engineReady: Promise<void> = Promise.resolve();

	private cronTimer: ReturnType<typeof setTimeout> | null = null;

	private readonly engineStorage: EngineStorage;
	/** Ack map for endpoint commands while no script engine is connected. */
	private readonly directCommands = new Map<
		string,
		{
			resolve: (value: DeviceResponse) => void;
			reject: (reason?: unknown) => void;
			timer: ReturnType<typeof setTimeout>;
		}
	>();
	/**
	 * Stable sink identity for this session. crashIsolation keys its rate-limit
	 * window by the engine sink, so this object must never be recreated.
	 */
	private readonly engineSink: ServerEngineSink;
	private readonly engineTransport: EngineTransport;

	constructor(projectId: string, deviceId: string, deps: SessionDeps) {
		this.projectId = projectId;
		this.deviceId = deviceId;
		this.deps = deps;
		this.engineStorage = new SqliteEngineStorage(
			deps.db,
			deviceId,
			() => this.disposed,
		);
		this.engineSink = {
			log: (level, message) => this.persistLog(level, message),
			state: (entityId, value) => this.emitState(entityId, value),
			error: (info) => {
				const error =
					info.error instanceof Error ? info.error : new Error(info.message);
				this.recordUserError(info.hook, error);
			},
			scriptCrashed: (error) => {
				if (this.disposed) return;
				this.deps.alerts?.scriptError(
					this.deviceId,
					"async",
					describeScriptError(error, {
						redactPrefixes: [this.deps.scripts.rootDir()],
					}),
				);
			},
		};
		this.engineTransport = {
			send: (command) => {
				const ws = this.deviceWs;
				if (!ws) throw new Error("Device not connected");
				const serialized = JSON.stringify(command);
				ws.send(serialized);
				this.recordUsage({ bytesOut: serialized.length });
			},
		};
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
		this.hardwareStates.clear();
		this.lastUsageFlushAt = this.connectedSince;
		this.startUsageTick();

		this.deps.db
			.query(
				"UPDATE devices SET connected = 1, last_connected_at = ?1 WHERE id = ?2",
			)
			.run(this.connectedSince, this.deviceId);

		emitStatusEvent(this.watchers, this.buildStatusEvent());

		// Resume the persisted cron schedule now that a socket is live. The
		// schedule re-arms again after the handshake loads the engine; this
		// keeps the connection-gated contract for a reconnect that has not
		// re-sent device_connected yet.
		void this.armCronTimerFromStorage();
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
		payload: unknown,
	): boolean {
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
		this.maybeSendOtaCommit(ws, matrix.buildSeq);
		this.engine?.setCapabilities(
			new Set(matrix.capabilities as DeviceCommandType[]),
		);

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

		emitStatusEvent(this.watchers, this.buildStatusEvent());
		this.deps.alerts?.deviceOnline(this.deviceId);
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
		this.deps.alerts?.deviceOffline(this.deviceId);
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
		flashSize: number | null;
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
			flashSize: this.deviceWs ? (this.capabilities?.flashSize ?? null) : null,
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

		let raw: unknown;
		try {
			raw = JSON.parse(data);
		} catch (error) {
			this.deps.logger.error(error, "Failed to parse message from device", {
				data,
			});
			return;
		}

		const rawRecord =
			raw !== null && typeof raw === "object" && !Array.isArray(raw)
				? (raw as Record<string, unknown>)
				: null;
		if (rawRecord?.type === "device_connected") {
			const parsedConnected = DeviceConnectedMessageSchema.safeParse(raw);
			if (!parsedConnected.success) {
				this.deps.logger.warn("Invalid device message", {
					error: parsedConnected.error.message,
				});
				return;
			}
			this.recordUsage({ messagesIn: 1, bytesIn: data.length });
			try {
				this.handleDeviceConnectedFrame(ws, parsedConnected.data.payload);
			} catch (error) {
				this.deps.logger.error(error, "Failed to dispatch device message", {
					data,
				});
			}
			return;
		}

		const parsed = DeviceMessageSchema.safeParse(raw);
		if (!parsed.success) {
			this.deps.logger.warn("Invalid device message", {
				error: parsed.error.message,
			});
			return;
		}
		if (parsed.data.type === "ota_result") {
			const resultNonce = parsed.data.payload.nonce;
			const attempt =
				typeof resultNonce === "string"
					? attemptByNonce(this.deps.db, this.deviceId, resultNonce)
					: null;
			if (attempt) {
				const ok = parsed.data.payload.ok === true;
				const code =
					typeof parsed.data.payload.code === "string"
						? parsed.data.payload.code.slice(0, 64)
						: null;
				// A bootloader/timeout rollback never sends ota_result; it is
				// inferred on reconnect. An explicit failure result therefore
				// always means the running image was kept.
				const status = ok ? "committed" : "failed";
				if (
					attempt.status === "committed" &&
					attempt.result_code !== "superseded" &&
					!ok
				) {
					this.persistLog(
						"warn",
						`Ignoring stale OTA failure after commit${code ? `: ${code}` : ""}`,
					);
					return;
				}
				markOtaAttempt(this.deps.db, attempt.id, status, {
					resultCode: code,
					clearResultCode: ok,
				});
				this.persistLog(
					ok ? "info" : "error",
					`OTA ${status}${code ? `: ${code}` : ""}`,
				);
			}
			return;
		}
		// Keepalive - never wakes user code (and never counts as usage).
		if (parsed.data.type === "ping") return;
		const message = parsed.data as DeviceResponse;

		this.recordUsage({ messagesIn: 1, bytesIn: data.length });

		try {
			// Fan out structured state events to watchers for known hardware
			// messages, alongside pending-command resolution and user dispatch.
			this.broadcastHardwareState(message);

			// Endpoint commands work even when the script failed to load.
			if (this.settleDirect(message)) return;

			// A response goes straight to the script: onDeviceConnect may be the
			// one waiting for it, and engineReady waits for onDeviceConnect.
			if (message.id && this.engine?.isAwaiting(message.id)) {
				this.engine.receive(message);
				return;
			}

			// Enqueue behind the handshake engine connect: a firmware can send
			// its first event in the same tick as device_connected.
			void this.engineReady
				.then(() => {
					this.engine?.receive(message);
				})
				.catch((error) => this.recordUserError("onMessage", error));
		} catch (error) {
			this.deps.logger.error(error, "Failed to dispatch device message", {
				data,
			});
		}
	}

	private handleDeviceConnectedFrame(
		ws: RuntimeSocket,
		payload: unknown,
	): void {
		if (!this.applyDeviceConnectedPayload(ws, payload)) return;
		this.clearLastError();
		const meta = this.meta;
		if (!meta) {
			this.deps.logger.error(
				new Error("device_connected without session metadata"),
				"Device connected frame has no metadata",
				{ deviceId: this.deviceId },
			);
			return;
		}
		// Chain connects: two device_connected frames must not race
		// (the second used to hit "already connected" and be logged as
		// a false load error).
		this.engineReady = this.engineReady
			.then(() => this.boundedConnect(meta))
			.catch((error) => {
				if (
					(error as { code?: string } | null)?.code === "engine_connect_timeout"
				) {
					this.persistLog(
						"warn",
						"device connect handler exceeded 5 s; commands use the direct transport, crons stay unarmed until the next deploy/reconnect",
					);
					this.deps.logger.warn(
						"Device connect handler did not finish in time; keeping the transport usable",
						{ deviceId: this.deviceId },
					);
					return;
				}
				this.recordUserError("load", error);
				this.deps.logger.error(error, "Failed to start device engine", {
					deviceId: this.deviceId,
				});
			});
	}

	handleDeviceClose(ws: RuntimeSocket, code: number, reason: string): void {
		if (ws !== this.deviceWs) return;
		// Bun rejects frames above maxPayloadLength at transport level and
		// reports this specific abnormal close. Log the limit (never the frame)
		// so operators can tell an oversized message from a normal disconnect.
		if (code === 1006 && reason === "Received too big message") {
			this.deps.logger.warn(
				"Device WebSocket frame exceeded the payload limit",
				{
					deviceId: this.deviceId,
					code,
					limit: WS_MAX_PAYLOAD_BYTES,
				},
			);
		}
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
		this.engine?.rejectPendingCommands(reason);
		this.rejectDirect(reason);

		const connectedSince = this.connectedSince;
		if (connectedSince !== null) {
			// Final flush of the elapsed delta since the last tick. Delta-based
			// (not absolute) so sub-second carry never double-counts.
			const elapsed = Math.floor((Date.now() - this.lastUsageFlushAt) / 1000);
			if (elapsed > 0) {
				this.recordUsage({ connectedSeconds: elapsed });
			}
		}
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
		this.deps.alerts?.deviceOffline(this.deviceId);

		const engine = this.engine;
		if (engine?.isConnected) {
			void engine.disconnect().catch((error) => {
				this.deps.logger.error(
					error,
					"Error in user worker onDeviceDisconnect",
					{
						deviceId: this.deviceId,
					},
				);
			});
		}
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
			this.deps.alerts?.scriptError(this.deviceId, kind, result.message);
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

	/** Awaitable view of the engine dispatch chain. */
	flushDispatch(): Promise<void> {
		return this.engine?.flush() ?? Promise.resolve();
	}

	// ------------------------------------------------------- engine loading

	/** Waits up to ENGINE_READY_TIMEOUT_MS for the handshake transition. */
	private waitForEngineReady(): Promise<void> {
		return new Promise<void>((resolve) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = () => {
				if (settled) return;
				settled = true;
				if (timer) clearTimeout(timer);
				resolve();
			};
			timer = setTimeout(finish, DeviceSession.ENGINE_READY_TIMEOUT_MS);
			(timer as { unref?: () => void }).unref?.();
			this.engineReady.then(finish, finish);
		});
	}

	/**
	 * Bounds one connect transition. The engine sets `connected` before running
	 * onDeviceConnect, so after a timeout commands still have a usable
	 * transport; a later handshake is not blocked behind the hung handler.
	 */
	private boundedConnect(meta: DeviceMeta): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				reject(new EngineConnectTimeoutError());
			}, DeviceSession.ENGINE_READY_TIMEOUT_MS);
			(timer as { unref?: () => void }).unref?.();
			this.connectEngine(meta).then(
				() => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve();
				},
				(error) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					reject(error);
				},
			);
		});
	}

	private async connectEngine(meta: DeviceMeta): Promise<void> {
		// A hung onDeviceConnect keeps `connectInFlight` true; later handshakes
		// collapse instead of queueing disconnect/connect behind it forever.
		if (this.connectInFlight) {
			this.deps.logger.warn("Device connect already in progress; collapsing", {
				deviceId: this.deviceId,
			});
			return;
		}
		this.connectInFlight = true;
		try {
			const engine = await this.getEngine(meta);
			if (engine.isConnected) await engine.disconnect();
			await engine.connect();
			await this.armCronTimer(await engine.nextCronFireAt());
		} finally {
			this.connectInFlight = false;
		}
	}

	private async getEngine(meta: DeviceMeta): Promise<DeviceEngine> {
		if (this.disposed) throw new Error("Device deleted");
		if (this.engine && this.engineVersionId === meta.versionId) {
			return this.engine;
		}
		if (this.enginePromise) return this.enginePromise;

		this.enginePromise = this.loadEngine(meta).finally(() => {
			this.enginePromise = null;
		});
		return this.enginePromise;
	}

	private async loadEngine(meta: DeviceMeta): Promise<DeviceEngine> {
		const scriptKey = `${meta.userId}/${meta.projectSlug}/${meta.deviceSlug}/${meta.versionId}.js`;
		const scriptPath = this.deps.scripts.filePath(scriptKey);
		let entrypoint: Awaited<ReturnType<typeof loadEntrypoint>>;
		try {
			installScriptLoader(this.deps.scripts.root);
			entrypoint = await loadEntrypoint({
				bundle: pathToFileURL(scriptPath).href,
				className: meta.entrypointName,
			});
		} catch (error) {
			const wrapped = error instanceof Error ? error : new Error(String(error));
			(wrapped as Error & { code?: string }).code = "script_load_failed";
			throw wrapped;
		}

		if (this.disposed) throw new Error("Device deleted");
		const previous = this.engine;
		const engine = new DeviceEngine({
			name: meta.deviceSlug,
			entrypoint,
			transport: this.engineTransport,
			storage: this.engineStorage,
			logger: engineLogger(this.deps.logger),
			sink: this.engineSink,
			hooks: {
				onUsage: (delta) =>
					this.recordUsage({
						messagesOut: delta.messagesOut,
						cronFires: delta.cronFires,
					}),
			},
			bridge: this.deps.makeBridge(meta),
			getVars: () => this.readEnvVars(meta.projectId),
			gateCommand: (type) => this.gateCommand(type),
			isConnectionAlive: () =>
				!this.disposed && this.deviceWs !== null && this.handshakeDone,
			echoConsole: true,
		});
		if (this.capabilities) {
			engine.setCapabilities(
				new Set(this.capabilities.capabilities as DeviceCommandType[]),
			);
		}

		previous?.dispose("Script version changed");
		this.engine = engine;
		this.engineVersionId = meta.versionId;
		this.meta = meta;
		return engine;
	}

	private readEnvVars(projectId: string): Record<string, string> {
		const rows = this.deps.db
			.query(
				"SELECT key, value, secret FROM project_env_vars WHERE project_id = ?1",
			)
			.all(projectId) as { key: string; value: string; secret: number }[];
		const vars: Record<string, string> = {};
		for (const r of rows) {
			if (!r.secret) {
				vars[r.key] = r.value;
				continue;
			}
			try {
				if (!this.deps.apiTokenSecret) {
					throw new Error("API token secret is unavailable");
				}
				vars[r.key] = decryptEnvValue(
					r.value,
					this.deps.apiTokenSecret,
					projectId,
					r.key,
				);
			} catch {
				// One unreadable secret must not hide every other variable from
				// the device; log only the key name, never the stored value.
				this.deps.logger.warn("Failed to decrypt secret env var; omitting it", {
					key: r.key,
				});
			}
		}
		return vars;
	}

	/** Matrix-only capability gate (same error shape the sender always used). */
	private gateCommand(commandType: DeviceCommand["type"]): void {
		const matrix = this.capabilities;
		if (matrixSupportsCommand(matrix, commandType)) return;
		const details = commandNotSupportedError(matrix, commandType);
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

	// --------------------------------------------------- REST endpoint surface

	async getConnectionStatus(): Promise<{
		connected: boolean;
		connectedSince: number | null;
		firmwareVersion: string | null;
		deviceType: string | null;
		protocol: number | null;
		flashSize: number | null;
		capabilities: string[];
		limits: FirmwareLimits | null;
		telemetry: FirmwareTelemetry | null;
		buildSeq: number | null;
		trustSeq: number | null;
		otaKeyIds: string[];
		caIds: string[];
		lastError: { message: string; kind: string; at: number } | null;
	}> {
		return {
			connected: this.deviceWs !== null,
			connectedSince: this.deviceWs ? this.connectedSince : null,
			firmwareVersion: this.firmwareInfo.firmwareVersion,
			deviceType: this.firmwareInfo.deviceType,
			protocol: this.capabilities?.protocol ?? null,
			flashSize: this.deviceWs ? (this.capabilities?.flashSize ?? null) : null,
			capabilities: this.capabilities?.capabilities ?? [],
			limits: this.capabilities?.limits ?? null,
			// Live-only: telemetry is null when disconnected (the last handshake
			// values would be stale) and after a server restart until the
			// device reconnects. `uptime_ms` is a snapshot taken at handshake
			// time; it does not advance while the connection is up.
			telemetry: this.deviceWs ? (this.capabilities?.telemetry ?? null) : null,
			buildSeq: this.deviceWs ? (this.capabilities?.buildSeq ?? null) : null,
			trustSeq: this.deviceWs ? (this.capabilities?.trustSeq ?? null) : null,
			otaKeyIds: this.deviceWs ? (this.capabilities?.otaKeyIds ?? []) : [],
			caIds: this.deviceWs ? (this.capabilities?.caIds ?? []) : [],
			lastError: this.lastError,
		};
	}

	/**
	 * Throws an actionable `command_not_supported` error when the firmware did
	 * not announce the command. Called before any frame is written, so callers
	 * fail fast instead of waiting out the ack timeout.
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

	/** Sends a server-initiated OTA offer; false when no device is connected. */
	sendOtaBegin(payload: Record<string, unknown>): boolean {
		const ws = this.deviceWs;
		if (!ws) return false;
		try {
			ws.send(JSON.stringify({ type: "ota_begin", payload }));
			return true;
		} catch (error) {
			this.deps.logger.warn("Failed to send ota_begin", { error });
			return false;
		}
	}

	private sendOtaCommit(ws: RuntimeSocket, attempt: OtaAttemptRow): void {
		try {
			ws.send(
				JSON.stringify({
					type: "ota_commit",
					payload: { build: attempt.build, nonce: attempt.nonce },
				}),
			);
		} catch (error) {
			this.deps.logger.warn("Failed to send ota_commit", { error });
		}
	}

	private maybeSendOtaCommit(
		ws: RuntimeSocket,
		buildSeq: number | undefined,
	): void {
		const now = Date.now();
		const attempt = activeOtaAttempt(this.deps.db, this.deviceId);
		if (!attempt) {
			if (buildSeq === undefined) return;
			// An inferred rollback is treated as a failure only until the real
			// ota_result arrives (or the device boots the target build and asks
			// for ota_commit again within the TTL). The handshake carries
			// build_seq, not the nonce, so revive by matching the attempt build.
			const rolledBack = rolledBackOtaAttempt(
				this.deps.db,
				this.deviceId,
				buildSeq,
			);
			if (!rolledBack) return;
			markOtaAttempt(this.deps.db, rolledBack.id, "verifying", {
				clearResultCode: true,
			});
			this.deps.logger.info("OTA attempt revived on reconnect", {
				deviceId: this.deviceId,
				build: rolledBack.build,
			});
			this.sendOtaCommit(ws, rolledBack);
			return;
		}
		if (buildSeq === attempt.build) {
			// Already verifying/offered with the target build means the device
			// booted it without our ota_commit being pending (manual USB flash,
			// or a commit that was already delivered): treat it as committed
			// instead of leaving the attempt stuck until the TTL.
			if (attempt.status === "verifying" || attempt.status === "offered") {
				markOtaAttempt(this.deps.db, attempt.id, "committed", {
					resultCode: "superseded",
				});
				this.deps.logger.info("OTA attempt committed on reconnect", {
					deviceId: this.deviceId,
					build: attempt.build,
				});
				return;
			}
			markOtaAttempt(this.deps.db, attempt.id, "verifying", {
				clearResultCode: true,
			});
			this.sendOtaCommit(ws, attempt);
			return;
		}
		// A device that reconnects on an older build after an active attempt
		// starts (download began, image was booted, or the offer was dropped by
		// a reboot) has likely lost that attempt. Wait a short quiet window
		// after updated_at so a spurious handshake during a legitimate download
		// does not lose the OTA, then clear it so a fresh offer is not blocked
		// for the 15-minute TTL. A queued ota_result still wins because it is
		// applied on the next frame and overwrites the inferred status.
		const quietForMs = now - attempt.updated_at;
		if ((buildSeq ?? 0) < attempt.build) {
			if (
				(attempt.status === "downloading" || attempt.status === "verifying") &&
				quietForMs >= OTA_ROLLBACK_INFER_QUIET_MS
			) {
				markOtaAttempt(this.deps.db, attempt.id, "rolled_back", {
					resultCode: "rollback_detected",
				});
				this.deps.logger.warn("OTA rolled back after boot", {
					deviceId: this.deviceId,
					from: attempt.build,
					to: buildSeq ?? 0,
				});
			} else if (attempt.status === "offered" && quietForMs > 2_000) {
				// Grace period: the initial device_connected frame can be
				// processed a few ms after a fresh offer was created on the
				// same connection; do not discard that offer.
				markOtaAttempt(this.deps.db, attempt.id, "failed", {
					resultCode: "offer_lost",
				});
				this.deps.logger.warn("OTA offer lost before download", {
					deviceId: this.deviceId,
					build: attempt.build,
				});
			}
		}
	}

	async handleCommand(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }> {
		if (!this.deviceWs) {
			return { status: 503, body: "Device not connected" };
		}
		if (!this.handshakeDone) {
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
		await this.waitForEngineReady();
		const engine = this.engine;
		if (engine?.isConnected) {
			try {
				const response = await engine.sendCommandAndWaitRaw(command);
				return { status: 200, body: JSON.stringify(response) };
			} catch (error) {
				const errorMessage =
					error instanceof Error ? error.message : "An unknown error occurred";
				const isTimeout = errorMessage.toLowerCase().includes("timeout");
				return { status: isTimeout ? 504 : 500, body: errorMessage };
			}
		}
		// The script failed to load (or never connected): commands still go to
		// the live socket so an operator can reflash/reboot and fix it.
		return this.directCommand(command);
	}

	private directCommand(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }> {
		return this.sendDirectAndWait(command).then(
			(response) => ({ status: 200, body: JSON.stringify(response) }),
			(error: unknown) => {
				const message =
					error instanceof Error ? error.message : "An unknown error occurred";
				const isTimeout = message.toLowerCase().includes("timeout");
				return { status: isTimeout ? 504 : 500, body: message };
			},
		);
	}

	private sendDirectAndWait(
		command: Omit<DeviceCommand, "id">,
	): Promise<DeviceResponse> {
		return new Promise<DeviceResponse>((resolve, reject) => {
			const ws = this.deviceWs;
			if (!ws) {
				reject(new Error("No active session"));
				return;
			}
			if (this.directCommands.size >= DEFAULT_MAX_PENDING_COMMANDS) {
				reject(new Error("command queue full"));
				return;
			}
			const full = { ...command, id: crypto.randomUUID() } as DeviceCommand;
			const timer = runOutsideScriptContext(() =>
				setTimeout(() => {
					this.directCommands.delete(full.id);
					reject(
						new Error(
							`Timeout: No response from device for command '${command.type}' with id '${full.id}' within ${DEFAULT_COMMAND_TIMEOUT_MS / 1000} seconds.`,
						),
					);
				}, DEFAULT_COMMAND_TIMEOUT_MS),
			);
			this.directCommands.set(full.id, { resolve, reject, timer });
			try {
				const serialized = JSON.stringify(full);
				ws.send(serialized);
				this.recordUsage({ messagesOut: 1, bytesOut: serialized.length });
			} catch (error) {
				clearTimeout(timer);
				this.directCommands.delete(full.id);
				reject(error);
			}
		});
	}

	private settleDirect(message: DeviceResponse): boolean {
		const pending = message.id
			? this.directCommands.get(message.id)
			: undefined;
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.directCommands.delete(message.id as string);
		if (message.type === "command_error") {
			const error = (message.payload as { error?: string }).error;
			pending.reject(new Error(`Device error: ${error}`));
		} else {
			pending.resolve(message);
		}
		return true;
	}

	private rejectDirect(reason: string): void {
		for (const [, pending] of this.directCommands) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this.directCommands.clear();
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
			await this.waitForEngineReady();
			const engine = this.engine;
			if (engine?.isConnected) {
				// Don't close the WebSocket - the device reboots and the
				// connection drops naturally. A close frame in the same TCP
				// segment as the reboot command hard-faults the Pico
				// (tcp_close inside lwIP recv).
				await engine.device.sendCommand({ type: "reboot", payload: {} });
			} else {
				const ws = this.deviceWs;
				if (!ws) return { rebooted: false, reason: "Device not connected" };
				const frame = {
					id: crypto.randomUUID(),
					type: "reboot",
					payload: {},
				} as DeviceCommand;
				const serialized = JSON.stringify(frame);
				ws.send(serialized);
				this.recordUsage({ messagesOut: 1, bytesOut: serialized.length });
			}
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
		// An offline device runs the currently deployed version, not the one its
		// last connection used.
		const meta = (this.deviceWs ? this.meta : null) ?? request.scriptMeta;
		try {
			const engine = await this.getEngine(meta);
			return await engine.invokeRemote(
				request.methodName,
				request.args,
				request.callDepth,
			);
		} catch (error) {
			const code = (error as { code?: string } | null)?.code;
			// The caller asked for something that does not exist: its mistake,
			// not a failure of this device's script.
			if (code === "method_not_found") throw error;
			this.recordUserError(
				code === "script_load_failed" ? "load" : "rpc",
				error,
			);
			throw error;
		}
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
			rows = this.latestStates();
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

	/** Persisted states plus hardware readings; the newest wins per entity. */
	private latestStates(): EntityStateRow[] {
		const latest = new Map(this.hardwareStates);
		for (const row of fetchLatestStates(this.deps.db, this.deviceId)) {
			const reading = latest.get(row.entity_id);
			if (!reading || (reading.updated_at ?? 0) <= (row.updated_at ?? 0)) {
				latest.set(row.entity_id, row);
			}
		}
		return [...latest.values()];
	}

	private broadcastHardwareState(message: DeviceResponse): void {
		const state = stateFromMessage(message);
		if (!state) return;
		this.hardwareStates.set(state.entity_id, {
			...state,
			value: JSON.stringify(state.value),
			updated_at: Date.now(),
		});
		for (const watcher of this.watchers) {
			this.liveDuringReplay.get(watcher)?.add(state.entity_id);
		}
		broadcastToWatchers(this.watchers, "state", state);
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
			const row = rows[index];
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
		this.engine?.dispose("Device deleted");
		this.engine = null;
		this.rejectDirect("Device deleted");

		const closeSocket = (ws: RuntimeSocket | null) => {
			if (!ws) return;
			try {
				ws.close(1001, "Device deleted");
			} catch {
				/* already closed */
			}
		};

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
		assertUserKey(key);
		return parseKvValue<T>(await this.engineStorage.get(key));
	}

	async kvPut<T>(key: string, value: T): Promise<void> {
		if (this.disposed) return;
		assertUserKey(key);
		await this.engineStorage.put(key, serializeKvValue(key, value));
	}

	async kvDelete(key: string): Promise<boolean> {
		if (this.disposed) return false;
		if (key.startsWith(INTERNAL_KEY_PREFIX)) return false;
		return this.engineStorage.delete(key);
	}

	// ------------------------------------------------------------------- crons

	/** Reads the persisted schedule and arms a timer without loading a script. */
	private async armCronTimerFromStorage(): Promise<void> {
		const next = this.nextStoredCronFireAt();
		if (next !== null) await this.armCronTimer(next);
	}

	private nextStoredCronFireAt(): number | null {
		const row = this.deps.db
			.query("SELECT value FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.get(this.deviceId, CRON_STORAGE_KEY) as {
			value: string | null;
		} | null;
		if (!row?.value) return null;
		try {
			const schedules = JSON.parse(row.value) as Record<
				string,
				{ nextFireAt: number }
			>;
			let next: number | null = null;
			for (const entry of Object.values(schedules)) {
				if (!Number.isFinite(entry.nextFireAt)) continue;
				if (next === null || entry.nextFireAt < next) next = entry.nextFireAt;
			}
			return next;
		} catch {
			return null;
		}
	}

	private async armCronTimer(target: number | null): Promise<void> {
		this.clearCronTimer();
		if (this.disposed || target === null || !this.deviceWs) return;
		const delay = Math.min(
			Math.max(target - Date.now(), 0),
			MAX_TIMER_DELAY_MS,
		);
		this.cronTimer = runOutsideScriptContext(() =>
			setTimeout(() => {
				this.cronTimer = null;
				if (Date.now() < target) {
					// Long-delay hop (target beyond the 32-bit timer ceiling).
					void this.armCronTimer(target);
					return;
				}
				void this.onCronTimerFire();
			}, delay),
		);
	}

	private clearCronTimer(): void {
		if (this.cronTimer) {
			clearTimeout(this.cronTimer);
			this.cronTimer = null;
		}
	}

	private async onCronTimerFire(): Promise<void> {
		if (this.disposed || !this.deviceWs) return;
		// A replacement socket may still be handshaking while the engine is
		// marked connected from the previous one. Do not spin on a past fire
		// time: wait at least a second for the handshake.
		if (!this.handshakeDone) {
			await this.armCronTimer(
				cronRearmTarget(this.nextStoredCronFireAt(), Date.now()),
			);
			return;
		}
		const engine = this.engine;
		if (!engine?.isConnected) {
			await this.armCronTimer(Date.now() + 1_000);
			return;
		}
		try {
			await engine.fireDueCrons(Date.now());
			let next = await engine.nextCronFireAt();
			if (next !== null && next <= Date.now()) {
				// Connection gate returned without advancing the schedule.
				next = Date.now() + 1_000;
			}
			if (!this.disposed && this.deviceWs && this.handshakeDone) {
				await this.armCronTimer(next);
			}
		} catch (error) {
			this.deps.logger.error(error, "Error in user worker onCron", {
				deviceId: this.deviceId,
			});
			// Reschedule instead of leaving the schedule unarmed.
			if (!this.disposed && this.deviceWs) {
				await this.armCronTimer(Date.now() + 60_000);
			}
		}
	}
}
