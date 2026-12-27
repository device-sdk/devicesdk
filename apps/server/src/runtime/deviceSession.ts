import type { Database } from "bun:sqlite";
import {
	type DeviceCommand,
	type DeviceResponse,
	type FirmwareLimits,
	type FirmwareTelemetry,
	WS_MAX_PAYLOAD_BYTES,
} from "@devicesdk/core";
import {
	assertUserKey,
	type CallableMethod,
	DEFAULT_MAX_PENDING_COMMANDS,
	type EngineBridge,
	type EngineStorage,
	INTERNAL_KEY_PREFIX,
	parseKvValue,
	serializeKvValue,
} from "@devicesdk/core/engine";
import { z } from "zod";
import type { AlertSink } from "../alerts/service";
import {
	STATE_ENTITY_ID_REGEX,
	WS_CLOSE_FIRMWARE_TOO_OLD,
	WS_CLOSE_REPLACED,
} from "../foundation/consts";
import {
	type matrixFromDeviceRow,
	parseDeviceHandshake,
} from "../foundation/firmwareCapabilities";
import type { ServerLogger } from "../foundation/logger";
import type { FsBlobStore } from "../storage/fsBlobStore";
import type { ServerEngineSink } from "./consoleCapture";
import { CronTimer } from "./cronTimer";
import { DeviceCommands } from "./deviceCommands";
import type { DeviceContext } from "./deviceContext";
import { DeviceErrors } from "./deviceErrors";
import { DeviceFeed } from "./deviceFeed";
import { DeviceFirmware } from "./deviceFirmware";
import { applyOtaResult, reconcileOtaAttempt } from "./deviceOta";
import { DeviceSleep } from "./deviceSleep";
import { DirectCommands } from "./directCommands";
import { SqliteEngineStorage } from "./engineAdapters";
import { EngineHost } from "./engineHost";
import { RecentIds } from "./recentIds";
import { describeScriptError } from "./scriptErrors";
import { ScriptCrashedError } from "./scriptRunner";
import { type ScriptRollback, ScriptTrial } from "./scriptTrial";
import type { DeviceMeta, RuntimeSocket } from "./types";
import { UsageMeter } from "./usageMeter";

const OfflineReadingsSchema = z.object({
	batch: z.number().int(),
	readings: z
		.array(
			z.object({
				entity_id: z.string().regex(STATE_ENTITY_ID_REGEX),
				value: z.number(),
				at: z.number().int().nonnegative(),
			}),
		)
		.max(64),
});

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
	/** How long a script may block its thread before it is stopped. */
	scriptBlockTimeoutMs?: number;
	/** How long a new version is on trial; overridable for tests. */
	scriptTrialMs?: number;
}

/**
 * The live connection of one device: WebSocket handshake, single live socket,
 * commands and usage. Its parts are in deviceFeed.ts (logs, states, watchers),
 * deviceErrors.ts, engineHost.ts (the user's script), cronTimer.ts,
 * deviceOta.ts and directCommands.ts.
 */
export class DeviceSession {
	readonly projectId: string;
	readonly deviceId: string;

	private deps: SessionDeps;
	private deviceWs: RuntimeSocket | null = null;
	private connectedSince: number | null = null;
	private transport = "websocket";
	/**
	 * Set by destroy(): the device/project/user was deleted. Every write path
	 * is guarded so an in-flight user handler cannot recreate orphan rows
	 * after the deletion transaction committed.
	 */
	private disposed = false;
	private meta: DeviceMeta | null = null;

	/**
	 * Why the last handshake was refused, or null when it was accepted. */
	private firmwareRefusal: string | null = null;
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

	/** Commands of the script that wait for a response. */
	private readonly awaited = new RecentIds(DEFAULT_MAX_PENDING_COMMANDS * 2);

	private readonly engineStorage: EngineStorage;
	private readonly context: DeviceContext;
	private readonly feed: DeviceFeed;
	private readonly errors: DeviceErrors;
	private readonly trial: ScriptTrial;
	private readonly firmware: DeviceFirmware;
	private readonly usage: UsageMeter;
	private readonly direct: DirectCommands;
	private readonly host: EngineHost;
	private readonly commands: DeviceCommands;
	private readonly cron: CronTimer;
	private readonly sleep: DeviceSleep;

	constructor(projectId: string, deviceId: string, deps: SessionDeps) {
		this.projectId = projectId;
		this.deviceId = deviceId;
		this.deps = deps;
		this.context = {
			db: deps.db,
			deviceId,
			logger: deps.logger,
			alerts: deps.alerts,
			isDisposed: () => this.disposed,
		};
		this.feed = new DeviceFeed(this.context, () => this.buildStatusEvent());
		this.trial = new ScriptTrial(this.context, {
			scripts: deps.scripts,
			trialMs: deps.scriptTrialMs,
			isConnected: () => this.deviceWs !== null,
			reboot: () => this.commands.rebootForDeploy(),
			notify: (rollback) => {
				this.persistLog(
					"warn",
					`Version ${rollback.from_version_id.slice(0, 8)} failed right after its deploy. Back to version ${rollback.to_version_id.slice(0, 8)}. ${rollback.reason}`,
				);
				this.feed.publishStatus();
			},
		});
		this.errors = new DeviceErrors(
			this.context,
			this.feed,
			[deps.scripts.rootDir()],
			(kind, error, message) => this.trial.onError(kind, error, message),
		);
		this.firmware = new DeviceFirmware(this.context);
		this.usage = new UsageMeter(this.context, projectId, deps.usageTickMs);
		this.sleep = new DeviceSleep(this.context, {
			fallAsleep: (byScript) => {
				if (byScript) this.trial.finish();
				const ws = this.deviceWs;
				this.handleConnectionLost("The device went to sleep");
				ws?.close(1000, "Sleep");
			},
			run: (command) => this.commands.run(command),
			log: (level, message) => this.persistLog(level, message),
			publishStatus: () => this.feed.publishStatus(),
		});
		this.direct = new DirectCommands((command) => {
			const frame = JSON.stringify(command);
			this.writeFrame(frame);
			this.sleep.sent(command, false);
			this.usage.record({ messagesOut: 1, bytesOut: frame.length });
		});
		this.engineStorage = new SqliteEngineStorage(
			deps.db,
			deviceId,
			() => this.disposed,
		);
		this.host = new EngineHost(this.context, {
			scripts: deps.scripts,
			apiTokenSecret: deps.apiTokenSecret,
			makeBridge: deps.makeBridge,
			storage: this.engineStorage,
			sink: this.createSink(),
			blockTimeoutMs: deps.scriptBlockTimeoutMs,
			send: (command, expectsResponse) => {
				if (!this.sleep.allows(command)) {
					this.host.engine?.receive({
						id: command.id,
						type: "command_ack",
						payload: { command_type: command.type },
					});
					return;
				}
				const frame = JSON.stringify(command);
				this.writeFrame(frame);
				this.usage.record({ bytesOut: frame.length });
				if (expectsResponse) this.awaited.add(command.id);
				this.sleep.sent(command, true);
			},
			firmware: () => this.firmware.capabilities,
			isConnectionAlive: () =>
				!this.disposed && this.deviceWs !== null && this.handshakeDone,
			recordUsage: (delta) => this.usage.record(delta),
			onLoaded: (meta) => {
				this.meta = meta;
			},
			onConnected: (nextCronAt) => this.cron.arm(nextCronAt),
			onCrashed: (error) => {
				this.awaited.clear();
				this.errors.record("crash", error);
			},
		});
		this.commands = new DeviceCommands({
			isOpen: () => this.deviceWs !== null,
			isReady: () => this.handshakeDone,
			sleepingUntil: () => this.sleep.until,
			firmwareRefusal: () => this.firmwareRefusal,
			firmware: this.firmware,
			host: this.host,
			direct: this.direct,
		});
		this.cron = new CronTimer(this.context, {
			isOpen: () => this.deviceWs !== null,
			isReady: () => this.handshakeDone,
			engine: () => this.host.engine,
		});
		try {
			const row = deps.db
				.query(
					`SELECT protocol, capabilities, limits, firmware_version, device_type,
					        last_error_message, last_error_kind, last_error_at,
					        current_version_id, rollback_from, rollback_reason, rollback_at,
					        sleeping_until, sleep_deadline
					 FROM devices WHERE id = ?1`,
				)
				.get(deviceId) as
				| (Parameters<typeof matrixFromDeviceRow>[0] & {
						last_error_message?: string | null;
						last_error_kind?: string | null;
						last_error_at?: number | null;
						current_version_id?: string | null;
						rollback_from?: string | null;
						rollback_reason?: string | null;
						rollback_at?: number | null;
						sleeping_until?: number | null;
						sleep_deadline?: number | null;
				  })
				| null;
			this.firmware.restore(row);
			if (row) this.sleep.restore(row);
			if (row?.last_error_message && row.last_error_at != null) {
				this.errors.restore({
					message: row.last_error_message,
					kind: row.last_error_kind ?? "error",
					at: row.last_error_at,
				});
			}
			if (row?.rollback_from && row.rollback_at) {
				this.trial.restore({
					from_version_id: row.rollback_from,
					to_version_id: row.current_version_id ?? "",
					reason: row.rollback_reason ?? "",
					at: row.rollback_at,
				});
			}
		} catch (err) {
			this.deps.logger.warn("capability matrix load failed (degraded)", {
				deviceId,
				error: (err as Error).message,
			});
		}
	}

	private createSink(): ServerEngineSink {
		return {
			log: (level, message) => this.persistLog(level, message),
			state: (entityId, value) => this.emitState(entityId, value),
			error: (info) => {
				const error =
					info.error instanceof Error ? info.error : new Error(info.message);
				this.errors.record(info.hook, error);
			},
			scriptCrashed: (error) => {
				if (this.disposed) return;
				const message = describeScriptError(error, {
					redactPrefixes: [this.deps.scripts.rootDir()],
				});
				this.deps.alerts?.scriptError(this.deviceId, "async", message);
				this.trial.onError("async", error, message);
			},
		};
	}

	private writeFrame(frame: string): void {
		if (!this.deviceWs) throw new Error("Device not connected");
		this.deviceWs.send(frame);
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
		this.transport = meta.transport ?? "websocket";
		this.handshakeDone = false;
		this.connectedSince = Date.now();
		this.sleep.woke();
		this.feed.resetHardwareStates();
		this.usage.start(this.connectedSince);

		this.deps.db
			.query(
				"UPDATE devices SET connected = 1, last_connected_at = ?1 WHERE id = ?2",
			)
			.run(this.connectedSince, this.deviceId);

		this.feed.publishStatus();

		// Resume the persisted cron schedule now that a socket is live. The
		// schedule re-arms again after the handshake loads the engine; this
		// keeps the connection-gated contract for a reconnect that has not
		// re-sent device_connected yet.
		this.cron.armFromStorage();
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
		this.firmwareRefusal = result.ok ? null : result.message;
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
					this.persistLog("error", result.message);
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
		this.firmware.announce(matrix);
		reconcileOtaAttempt(this.context, ws, matrix.buildSeq);
		this.host.engine?.setFirmware(matrix);
		this.host.engine?.setAlive(true);

		this.firmware.save(matrix);
		this.feed.publishStatus();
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
		this.cron.clear();
		this.feed.publishStatus();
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
		sleepingUntil: number | null;
		firmwareVersion: string | null;
		deviceType: string | null;
		protocol: number | null;
		flashSize: number | null;
		capabilities: string[];
		limits: FirmwareLimits | null;
		lastError: { message: string; kind: string; at: number } | null;
		rollback: ScriptRollback | null;
	} {
		return {
			connected: this.deviceWs !== null,
			connectedSince: this.connectedSince,
			sleepingUntil: this.sleep.until,
			...this.firmware.status(this.deviceWs !== null),
			lastError: this.errors.last,
			rollback: this.trial.last,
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
			this.usage.record({ messagesIn: 1, bytesIn: data.length });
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
			applyOtaResult(this.context, this.feed, parsed.data.payload);
			return;
		}
		if (parsed.data.type === "offline_readings") {
			this.usage.record({ messagesIn: 1, bytesIn: data.length });
			this.receiveOfflineReadings(ws, parsed.data.payload);
			return;
		}
		// Keepalive - never wakes user code (and never counts as usage).
		if (parsed.data.type === "ping") return;
		const message = parsed.data as DeviceResponse;

		this.usage.record({ messagesIn: 1, bytesIn: data.length });

		try {
			// Fan out structured state events to watchers for known hardware
			// messages, alongside pending-command resolution and user dispatch.
			const reading = this.feed.publishHardwareState(message);
			if (reading) {
				this.deps.alerts?.entityValue(
					this.deviceId,
					reading.entity_id,
					reading.value,
				);
			}

			// Endpoint commands work even when the script failed to load.
			if (this.direct.settle(message)) {
				this.sleep.answered(message);
				return;
			}

			// A response goes straight to the script: onDeviceConnect may be the
			// one waiting for it, and whenReady waits for onDeviceConnect.
			if (message.id && this.awaited.delete(message.id)) {
				this.host.engine?.receive(message);
				this.sleep.answered(message);
				return;
			}

			// Enqueue behind the handshake engine connect: a firmware can send
			// its first event in the same tick as device_connected.
			void this.host
				.whenReady(() => {
					this.host.engine?.receive(message);
				})
				.catch((error) => this.errors.record("onMessage", error));
			this.sleep.answered(message);
		} catch (error) {
			this.deps.logger.error(error, "Failed to dispatch device message", {
				data,
			});
		}
	}

	/** The board forgets a batch, and sends the next one, after the answer. */
	private receiveOfflineReadings(ws: RuntimeSocket, payload: unknown): void {
		const batch = OfflineReadingsSchema.safeParse(payload);
		if (!batch.success) {
			this.deps.logger.warn("Invalid offline readings", {
				deviceId: this.deviceId,
				error: batch.error.message,
			});
			return;
		}
		try {
			this.feed.storeOfflineReadings(batch.data.readings);
			ws.send(
				JSON.stringify({
					type: "offline_readings_ack",
					payload: {
						batch: batch.data.batch,
						now: Math.floor(Date.now() / 1000),
					},
				}),
			);
		} catch (error) {
			this.deps.logger.error(error, "Failed to store offline readings", {
				deviceId: this.deviceId,
			});
		}
	}

	private handleDeviceConnectedFrame(
		ws: RuntimeSocket,
		payload: unknown,
	): void {
		if (!this.applyDeviceConnectedPayload(ws, payload)) return;
		this.errors.clear();
		if (this.firmware.capabilities?.telemetry?.failsafe_applied === true) {
			this.persistLog(
				"warn",
				"The device was without the server for too long and set its fail-safe outputs",
			);
		}
		const meta = this.meta;
		if (!meta) {
			this.deps.logger.error(
				new Error("device_connected without session metadata"),
				"Device connected frame has no metadata",
				{ deviceId: this.deviceId },
			);
			return;
		}
		this.trial.begin(meta);
		this.host.connect(meta, (error) => {
			if (
				(error as { code?: string } | null)?.code === "engine_connect_timeout"
			) {
				this.persistLog(
					"warn",
					"device connect handler exceeded 5 s; commands use the direct transport, crons stay unarmed until the next deploy/reconnect",
				);
				this.context.logger.warn(
					"Device connect handler did not finish in time; keeping the transport usable",
					{ deviceId: this.deviceId },
				);
				return;
			}
			// The crash itself was already recorded.
			if (error instanceof ScriptCrashedError) return;
			this.errors.record("load", error);
			this.context.logger.error(error, "Failed to start device engine", {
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
			`Connection closed. Code: ${code}, Reason: ${reason}`,
		);
	}

	handleDeviceError(ws: RuntimeSocket, error: unknown): void {
		if (ws !== this.deviceWs) return;
		this.handleConnectionLost(`WebSocket error: ${error}`);
	}

	private finalizeOutgoingSocket(reason: string): void {
		this.awaited.clear();
		this.host.engine?.setAlive(false);
		this.host.engine?.rejectPendingCommands(reason);
		this.direct.rejectAll(reason);
		this.usage.stop();
	}

	private handleConnectionLost(reason: string): void {
		this.finalizeOutgoingSocket(reason);
		this.handshakeDone = false;
		this.deviceWs = null;
		this.connectedSince = null;
		this.cron.clear();
		this.trial.stop();

		this.feed.publishStatus();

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
		this.deps.alerts?.deviceOffline(
			this.deviceId,
			this.sleep.deadline ?? undefined,
		);

		const engine = this.host.engine;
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

	/** The user deployed a version: what the previous one did is history. */
	scriptDeployed(): void {
		this.trial.deployed();
		this.errors.clear();
	}

	/** Awaitable view of the engine dispatch chain. */
	flushDispatch(): Promise<void> {
		return this.host.engine?.flush() ?? Promise.resolve();
	}

	// --------------------------------------------------- REST endpoint surface

	async getConnectionStatus(): Promise<{
		connected: boolean;
		connectedSince: number | null;
		transport: string | null;
		sleepingUntil: number | null;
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
			transport: this.deviceWs ? this.transport : null,
			sleepingUntil: this.sleep.until,
			...this.firmware.status(this.deviceWs !== null),
			...this.firmware.liveStatus(this.deviceWs !== null),
			lastError: this.errors.last,
		};
	}

	/** Throws when the firmware cannot run a command; see DeviceCommands. */
	assertCommandSupported(commandType: DeviceCommand["type"]): void {
		this.commands.assertSupported(commandType);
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

	handleCommand(
		command: Omit<DeviceCommand, "id">,
	): Promise<{ status: number; body: string }> {
		return this.commands.run(command);
	}

	triggerRebootForDeploy(): Promise<{ rebooted: boolean; reason: string }> {
		return this.commands.rebootForDeploy();
	}

	/** `keep_awake` was turned off. */
	allowSleep(): void {
		this.sleep.resume();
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
			const engine = await this.host.get(meta);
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
			if (error instanceof ScriptCrashedError) throw error;
			this.errors.record(code === "script_load_failed" ? "load" : "rpc", error);
			throw error;
		}
	}

	/** The methods that `handleRemoteCall` accepts. */
	async listMethods(scriptMeta: DeviceMeta): Promise<CallableMethod[]> {
		const meta = (this.deviceWs ? this.meta : null) ?? scriptMeta;
		return (await this.host.get(meta)).methods();
	}

	// ------------------------------------------------------------- watcher WS

	attachWatcher(
		ws: RuntimeSocket,
		options: { backfillLimit?: number; backfillLevel?: string },
	): void {
		this.feed.attach(ws, options);
	}

	/** Closes the watchers of an account that lost its access. */
	closeWatchers(userId: string): void {
		this.feed.close(userId);
	}

	detachWatcher(ws: RuntimeSocket): void {
		this.feed.detach(ws);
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

		this.cron.clear();
		this.usage.cancel();
		this.errors.dispose();
		this.trial.stop();
		this.sleep.stop();
		this.host.dispose("Device deleted");
		this.direct.rejectAll("Device deleted");
		try {
			this.deviceWs?.close(1001, "Device deleted");
		} catch {
			/* already closed */
		}
		this.deviceWs = null;
		this.connectedSince = null;
		this.feed.dispose("Device deleted");
	}

	// ------------------------------------------------------------ logs + state

	persistLog(level: string, message: string): void {
		this.feed.persistLog(level, message);
	}

	emitState(entityId: string, value: unknown): void {
		this.feed.emitState(entityId, value);
		this.deps.alerts?.entityValue(this.deviceId, entityId, value);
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
}
