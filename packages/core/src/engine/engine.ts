import { parseHexBytes } from "../bytes.js";
import type { DeviceCommand, DeviceCommandType } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import { validateDeviceCommandPayload } from "../validation.js";
import {
	installConsoleCapture,
	runOutsideScriptContext,
	runWithLogCapture,
} from "./console.js";
import {
	CRON_STORAGE_KEY,
	type CronStorage,
	earliestFireTime,
	nextCronTime,
	resolveDueCrons,
} from "./cron.js";
import {
	assertUserKey,
	INTERNAL_KEY_PREFIX,
	parseKvValue,
	serializeKvValue,
} from "./kv.js";
import type {
	EngineBridge,
	EngineCapabilities,
	EngineClock,
	EngineLogger,
	EngineSink,
	EngineStorage,
	EngineTransport,
} from "./ports.js";
import { realClock } from "./ports.js";
import {
	type CallableMethod,
	createWorker,
	type EngineEntrypoint,
	type EngineWorker,
	makeDevicesProxy,
	runWithRpcDepth,
} from "./script.js";
import { EngineDeviceSender, type SenderHost } from "./sender.js";

/** Usage deltas the adapter can aggregate (bytes remain wire-level and adapter-side). */
export interface EngineUsageDelta {
	messagesIn?: number;
	messagesOut?: number;
	cronFires?: number;
}

export interface EngineHooks {
	/**
	 * Optional usage accounting hook. The server adapter maps these deltas to
	 * its 5-minute buckets; byte counts and connected_seconds stay adapter-side
	 * because they depend on the socket and connection lifecycle.
	 */
	onUsage?(delta: EngineUsageDelta): void;
}

export interface EngineOptions {
	name?: string;
	/** Device-script class. Use loadEntrypoint() to obtain it from a bundle. */
	entrypoint: EngineEntrypoint;
	transport: EngineTransport;
	storage: EngineStorage;
	clock?: EngineClock;
	logger?: EngineLogger;
	sink: EngineSink;
	hooks?: EngineHooks;
	/** Inter-device RPC dispatcher. Defaults to a clear "not registered" error. */
	bridge?: EngineBridge;
	getVars?: () => Promise<Record<string, string>> | Record<string, string>;
	/** Firmware command list. null/undefined disables the capability gate. */
	capabilities?: EngineCapabilities;
	/**
	 * Server-specific capability gate. When set, it replaces the generic
	 * `capabilities` check and can throw the server's rich error (code/hint/
	 * docs, firmware version). The engine still owns the call ordering.
	 * @internal Server adapter seam, not part of the user-facing API.
	 */
	gateCommand?(type: DeviceCommandType): void;
	/**
	 * Synchronous connection gate for adapters whose socket can close before a
	 * queued dispatch runs. Defaults to the engine's own connected flag.
	 * @internal Server adapter seam.
	 */
	isConnectionAlive?(): boolean;
	/**
	 * Whether the board has something saved from this command. The engine removes
	 * it when the script connects without sending the command: it belongs to an
	 * older script.
	 */
	hasSaved?(type: SavedCommandType): boolean;
	commandTimeoutMs?: number;
	maxPendingCommands?: number;
	/** Echo captured console output to the host console. */
	echoConsole?: boolean;
}

interface PendingCommand {
	resolve: (value: DeviceResponse) => void;
	reject: (reason?: unknown) => void;
	timer: ReturnType<typeof setTimeout>;
}

/** Default awaited-command timeout shared with adapter fallbacks. */
export const DEFAULT_COMMAND_TIMEOUT_MS = 5000;
/** Default pending-style command queue cap shared with adapter fallbacks. */
export const DEFAULT_MAX_PENDING_COMMANDS = 100;

/** Settings that a board keeps in flash, as the commands that remove them. */
const EMPTY_SAVED_COMMANDS = [
	{ type: "configure_local_rules", payload: { rules: [] } },
	{
		type: "configure_offline_readings",
		payload: { every_s: 60, readings: [] },
	},
] as const satisfies Omit<DeviceCommand, "id">[];

export type SavedCommandType = (typeof EMPTY_SAVED_COMMANDS)[number]["type"];

/** The board sends only the bytes of a `uart_data`. */
function withUartText(message: DeviceResponse): DeviceResponse {
	if (message.type !== "uart_data") return message;
	const text = new TextDecoder().decode(parseHexBytes(message.payload.data));
	return {
		...message,
		payload: { ...message.payload, text: text.replace(/\r$/, "") },
	};
}

/**
 * Device engine: the shared session semantics for one device script.
 *
 * Owns the per-device FIFO dispatch chain, console capture, cron schedule
 * (UTC, connection-gated, missed slots skipped), inter-device RPC depth,
 * command id/timeout/capability/validation path, KV limits and
 * state/log emissions. It knows nothing about WebSockets, SQLite, Hono or Bun:
 * those arrive through the ports.
 *
 * Alarm contract for adapters: call {@link nextCronFireAt} after connect and
 * after every fire, arm a timer for that instant, then call
 * {@link fireDueCrons}. The engine does not own timers; the harness drives the
 * same path with its fake clock. `dispose()` permanently stops the device.
 */
export class DeviceEngine implements SenderHost {
	readonly name: string;
	readonly device: EngineDeviceSender;
	private readonly entrypoint: EngineEntrypoint;
	private readonly transport: EngineTransport;
	private readonly storage: EngineStorage;
	private readonly clock: EngineClock;
	private readonly logger: EngineLogger;
	private readonly sink: EngineSink;
	private readonly hooks: EngineHooks;
	private readonly bridge: EngineBridge;
	private readonly getVars: () =>
		| Promise<Record<string, string>>
		| Record<string, string>;
	private capabilities: EngineCapabilities;
	private readonly gateCommand?: (type: DeviceCommandType) => void;
	private readonly isConnectionAlive?: () => boolean;
	private readonly hasSaved?: (type: SavedCommandType) => boolean;
	private readonly sentTypes = new Set<DeviceCommandType>();
	private readonly commandTimeoutMs: number;
	private readonly maxPendingCommands: number;
	private readonly echoConsole: boolean;

	private instance!: Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	};
	private worker!: EngineWorker;
	private connected = false;
	private disposed = false;
	private disposeReason = "Device deleted";
	private chain: Promise<void> = Promise.resolve();
	private pending = new Map<string, PendingCommand>();

	constructor(options: EngineOptions) {
		this.name = options.name ?? "device";
		this.entrypoint = options.entrypoint;
		this.transport = options.transport;
		this.storage = this.guardStorage(options.storage);
		this.clock = options.clock ?? realClock;
		this.logger = options.logger ?? {};
		this.sink = options.sink;
		this.hooks = options.hooks ?? {};
		this.capabilities = options.capabilities ?? null;
		this.gateCommand = options.gateCommand;
		this.isConnectionAlive = options.isConnectionAlive;
		this.hasSaved = options.hasSaved;
		this.commandTimeoutMs =
			options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
		this.maxPendingCommands =
			options.maxPendingCommands ?? DEFAULT_MAX_PENDING_COMMANDS;
		this.echoConsole = options.echoConsole ?? false;
		this.bridge =
			options.bridge ??
			(async (slug) => {
				throw new Error(
					`Device "${slug}" not found in project (no bridge configured)`,
				);
			});
		this.getVars = options.getVars ?? (() => ({}));

		installConsoleCapture();

		this.device = new EngineDeviceSender(this);
		this.instance = this.createInstance();
		this.worker = createWorker(this.instance);
	}

	private createInstance(): Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	} {
		const vars = {
			get: async (key: string) => (await this.getVars())[key],
			getAll: async () => ({ ...(await this.getVars()) }),
		};
		const env = Object.freeze({
			DEVICE: this.device,
			DEVICES: makeDevicesProxy(this.bridge),
			VARS: vars,
		});
		try {
			return new this.entrypoint({}, env) as Record<string, unknown> & {
				crons?: Record<string, string>;
				env: unknown;
			};
		} catch (error) {
			throw new Error(
				`Failed to instantiate "${this.name}": ${
					error instanceof Error ? error.message : String(error)
				}`,
				{ cause: error },
			);
		}
	}

	// --------------------------------------------------------------- lifecycle

	get isConnected(): boolean {
		return this.connected;
	}

	get isDisposed(): boolean {
		return this.disposed;
	}

	get now(): number {
		return this.clock.now();
	}

	/** Connects the device: runs onDeviceConnect, then arms crons. */
	connect(): Promise<void> {
		return this.enqueue(async () => {
			this.assertAlive();
			if (this.connected) {
				throw new Error(`Device "${this.name}" is already connected`);
			}
			this.connected = true;
			this.sentTypes.clear();
			const ok = await this.runHandler("onDeviceConnect", () =>
				this.worker.onDeviceConnect(),
			);
			if (ok) await this.removeOldSettings();
			await this.initializeCrons();
		});
	}

	/** Marks the device offline and runs onDeviceDisconnect. */
	disconnect(): Promise<void> {
		return this.enqueue(async () => {
			if (this.disposed || !this.connected) return;
			this.connected = false;
			this.rejectPending("Connection closed");
			await this.runHandler("onDeviceDisconnect", () =>
				this.worker.onDeviceDisconnect(),
			);
		});
	}

	/**
	 * Permanently tears the device down: rejects pending commands, stops new
	 * events and prevents any further user-code dispatch. In-flight handlers
	 * may still finish; every write path checks `disposed`.
	 */
	dispose(reason = "Device deleted"): void {
		if (this.disposed) return;
		this.disposed = true;
		this.connected = false;
		this.disposeReason = reason;
		this.rejectPending(reason);
		this.chain = Promise.resolve();
	}

	/** Delivers a device event to onMessage (FIFO), resolving pending acks first. */
	deliverMessage(message: DeviceResponse): Promise<void> {
		return this.enqueue(async () => {
			if (this.disposed) return;
			if (!this.connected) {
				throw new Error(
					`Device "${this.name}" is not connected; cannot deliver a message.`,
				);
			}
			await this.runHandler("onMessage", () =>
				this.worker.onMessage(withUartText(message)),
			);
		});
	}

	/** Whether a script is waiting for the response with this command id. */
	isAwaiting(commandId: string): boolean {
		return this.pending.has(commandId);
	}

	/**
	 * Transport-side entry point for a frame from the device: resolves a pending
	 * command by id or dispatches onMessage. Returns whether it was an ack.
	 */
	receive(message: DeviceResponse): boolean {
		if (this.disposed) return false;
		this.reportUsage({ messagesIn: 1 });
		const pending = message.id ? this.pending.get(message.id) : undefined;
		if (pending) {
			clearTimeout(pending.timer);
			this.pending.delete(message.id as string);
			if (message.type === "command_error") {
				const error = (message.payload as { error?: string }).error;
				pending.reject(new Error(`Device error: ${error}`));
			} else {
				pending.resolve(message);
			}
			return true;
		}
		if (this.connected) {
			void this.enqueue(() =>
				this.runHandler("onMessage", () =>
					this.worker.onMessage(withUartText(message)),
				),
			);
		}
		return false;
	}

	/** Advances the clock to `now` and fires every due cron (manual test clock). */
	tick(now: number): Promise<void> {
		return this.enqueue(async () => {
			this.assertAlive();
			if (!Number.isFinite(now)) {
				throw new Error(`tick: invalid timestamp ${now}`);
			}
			if (now <= this.clock.now()) {
				throw new Error(
					`tick target (${new Date(now).toISOString()}) must be after the current time (${new Date(this.clock.now()).toISOString()})`,
				);
			}
			this.clock.setNow?.(now);
			if (!this.connected) return;
			await this.processDueCrons(now);
		});
	}

	/**
	 * Production alarm entry point: dispatches every cron due at `now`. Unlike
	 * `tick`, it does not advance the clock and has no monotonicity restriction,
	 * so a real-time adapter can call it from a timer. Returns the names fired.
	 */
	fireDueCrons(now = this.clock.now()): Promise<string[]> {
		return this.enqueue(async () => {
			if (this.disposed || !this.connected) return [];
			return await this.processDueCrons(now);
		});
	}

	/** Earliest persisted cron fire time, or null when nothing is scheduled. */
	async nextCronFireAt(): Promise<number | null> {
		if (this.disposed) return null;
		const schedules =
			(await this.storage
				.getInternal(CRON_STORAGE_KEY)
				.then((raw) => parseKvValue<CronStorage>(raw))) ?? {};
		const next = earliestFireTime(schedules);
		return Number.isFinite(next) ? next : null;
	}

	/** Advances to a named cron's next fire time and runs onCron(name) once. */
	runCron(name: string): Promise<void> {
		return this.enqueue(async () => {
			this.assertAlive();
			if (!this.connected) {
				throw new Error(
					`Device "${this.name}" is not connected; cannot run a cron.`,
				);
			}
			const schedules =
				(await this.storage
					.getInternal(CRON_STORAGE_KEY)
					.then((raw) => parseKvValue<CronStorage>(raw))) ?? {};
			const entry = schedules[name];
			if (!entry) {
				const declared = Object.keys(this.instance.crons ?? {}).join(", ");
				throw new Error(
					`Cron "${name}" is not scheduled (declared: ${declared || "none"}; invalid expressions are skipped with a warning log)`,
				);
			}
			if (entry.nextFireAt > this.clock.now()) {
				this.clock.setNow?.(entry.nextFireAt);
			}
			const now = this.clock.now();
			schedules[name] = {
				cron: entry.cron,
				nextFireAt: nextCronTime(entry.cron, now),
			};
			await this.storage.putInternal(
				CRON_STORAGE_KEY,
				JSON.stringify(schedules),
			);
			await this.runHandler("onCron", () => this.worker.onCron(name), name);
			this.reportUsage({ cronFires: 1 });
		});
	}

	/** Calls a public script method (harness/CLI entry point). */
	async call(method: string, args: unknown[] = []): Promise<unknown> {
		this.assertAlive();
		return await this.withCapture(() =>
			this.worker.callMethod(method, args, 0),
		);
	}

	/** Inter-device RPC entry point; used by the DEVICES proxy. */
	async invokeRemote(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		if (this.disposed) throw new Error(this.disposeReason);
		return await this.withCapture(() =>
			this.worker.callMethod(method, args, callDepth),
		);
	}

	/** The methods that `call` and `invokeRemote` accept. */
	methods(): CallableMethod[] {
		return this.worker.methods();
	}

	/** Awaitable view of the FIFO chain. */
	flush(): Promise<void> {
		return this.chain.then(
			() => undefined,
			() => undefined,
		);
	}

	/** Cron names/expressions declared by the script. */
	get crons(): Record<string, string> {
		return { ...(this.instance.crons ?? {}) };
	}

	/** The instantiated user-script object (introspection/tests). */
	get scriptInstance(): Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	} {
		return this.instance;
	}

	// ----------------------------------------------------------------- sender

	/**
	 * Replaces the command list after a firmware handshake.
	 * @internal Server adapter seam.
	 */
	setCapabilities(capabilities: EngineCapabilities): void {
		this.capabilities = capabilities;
	}

	assertSupported(type: DeviceCommandType): void {
		if (this.gateCommand) {
			this.gateCommand(type);
			return;
		}
		if (!this.capabilities) return;
		if (this.capabilities.has(type)) return;
		const available = [...this.capabilities].sort().join(", ") || "none";
		const error = new Error(
			`command_not_supported: the device does not implement "${type}".`,
		) as Error & { code?: string; hint?: string; docs?: string };
		error.code = "command_not_supported";
		error.hint = `Supported commands: ${available}. Reflash the device with current firmware or fix the script.`;
		error.docs = "https://docs.devicesdk.com/concepts/device-api/";
		throw error;
	}

	async send(command: Omit<DeviceCommand, "id">): Promise<void> {
		this.assertAlive();
		if (!this.connected) throw new Error("Device not connected");
		this.assertSupported(command.type);
		validateDeviceCommandPayload(command);
		this.sentTypes.add(command.type);
		this.transport.send(
			{
				...command,
				id: crypto.randomUUID(),
			} as DeviceCommand,
			false,
		);
		this.reportUsage({ messagesOut: 1 });
	}

	sendAndWait(command: Omit<DeviceCommand, "id">): Promise<DeviceResponse> {
		return this.sendAndWaitInternal(command, true);
	}

	/**
	 * Server REST/endpoint path: assigns the id, waits for the ack and applies
	 * the timeout, but leaves payload validation to the HTTP contract (the
	 * endpoint already validated its body and historically forwarded it
	 * verbatim). Script-originated commands must use sendAndWait().
	 * @internal Server adapter seam.
	 */
	sendCommandAndWaitRaw(
		command: Omit<DeviceCommand, "id">,
	): Promise<DeviceResponse> {
		return this.sendAndWaitInternal(command, false);
	}

	private sendAndWaitInternal(
		command: Omit<DeviceCommand, "id">,
		validate: boolean,
	): Promise<DeviceResponse> {
		return new Promise<DeviceResponse>((resolve, reject) => {
			if (this.disposed) {
				reject(new Error(this.disposeReason));
				return;
			}
			if (!this.connected) {
				reject(new Error("No active session"));
				return;
			}
			try {
				if (validate) {
					this.assertSupported(command.type);
					validateDeviceCommandPayload(command);
				}
				this.sentTypes.add(command.type);
			} catch (error) {
				reject(error);
				return;
			}
			if (this.pending.size >= this.maxPendingCommands) {
				reject(new Error("Too many pending commands"));
				return;
			}

			const full = {
				...command,
				id: crypto.randomUUID(),
			} as DeviceCommand;
			const timeoutSeconds = this.commandTimeoutMs / 1000;
			const timer = runOutsideScriptContext(() =>
				setTimeout(() => {
					this.pending.delete(full.id);
					reject(
						new Error(
							`Timeout: No response from device for command '${command.type}' with id '${full.id}' within ${timeoutSeconds} seconds.`,
						),
					);
				}, this.commandTimeoutMs),
			);

			this.pending.set(full.id, { resolve, reject, timer });
			try {
				this.transport.send(full, true);
				this.reportUsage({ messagesOut: 1 });
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(full.id);
				reject(error);
			}
		});
	}

	/**
	 * Rejects pending command promises (socket replaced / torn down).
	 * @internal Server adapter seam.
	 */
	rejectPendingCommands(reason: string): void {
		this.rejectPending(reason);
	}

	async kvGet<T>(key: string): Promise<T | undefined> {
		if (this.disposed) return undefined;
		assertUserKey(key);
		return parseKvValue<T>(await this.storage.get(key));
	}

	async kvPut<T>(key: string, value: T): Promise<void> {
		if (this.disposed) return;
		assertUserKey(key);
		await this.storage.put(key, serializeKvValue(key, value));
	}

	async kvDelete(key: string): Promise<boolean> {
		if (this.disposed) return false;
		// Match the server: deleting a reserved key is a silent no-op.
		if (key.startsWith(INTERNAL_KEY_PREFIX)) return false;
		return this.storage.delete(key);
	}

	persistLog(level: string, message: string): void {
		if (this.disposed) return;
		this.sink.log(level, message);
	}

	emitState(entityId: string, value: unknown): void {
		if (this.disposed) return;
		this.sink.state?.(entityId, value, "user");
	}

	// --------------------------------------------------------------- internals

	/** Blocks KV and cron-schedule calls that start after disposal. */
	private guardStorage(raw: EngineStorage): EngineStorage {
		return {
			get: (key) => {
				if (this.disposed) return Promise.resolve(undefined);
				return raw.get(key);
			},
			put: (key, serialized) => {
				if (this.disposed) return Promise.resolve();
				return raw.put(key, serialized);
			},
			delete: (key) => {
				if (this.disposed) return Promise.resolve(false);
				return raw.delete(key);
			},
			getInternal: (key) => {
				if (this.disposed) return Promise.resolve(undefined);
				return raw.getInternal(key);
			},
			putInternal: (key, serialized) => {
				if (this.disposed) return Promise.resolve();
				return raw.putInternal(key, serialized);
			},
			deleteInternal: (key) => {
				if (this.disposed) return Promise.resolve();
				return raw.deleteInternal(key);
			},
		};
	}

	private reportUsage(delta: EngineUsageDelta): void {
		if (this.disposed) return;
		this.hooks.onUsage?.(delta);
	}

	private connectionAlive(): boolean {
		if (this.disposed || !this.connected) return false;
		return this.isConnectionAlive ? this.isConnectionAlive() : true;
	}

	private assertAlive(): void {
		if (this.disposed) throw new Error(this.disposeReason);
	}

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.chain.then(fn, fn);
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private withCapture<T>(fn: () => Promise<T>): Promise<T> {
		return runWithLogCapture(
			{
				sink: this.sink,
				echo: this.echoConsole,
				isDisposed: () => this.disposed,
			},
			fn,
		);
	}

	private async runHandler(
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron",
		fn: () => Promise<void>,
		name?: string,
	): Promise<boolean> {
		if (this.disposed) return false;
		try {
			// Event handlers always start at depth 0, even when they are
			// enqueued synchronously from inside an RPC method.
			await runWithRpcDepth(0, () => this.withCapture(fn));
			return true;
		} catch (error) {
			if (this.disposed) return false;
			const message = error instanceof Error ? error.message : String(error);
			this.sink.error?.({
				hook,
				...(name !== undefined ? { name } : {}),
				message,
				error,
			});
			this.logger.error?.(
				error,
				`Error in user worker ${hook}${name ? ` (${name})` : ""}`,
				{ device: this.name },
			);
			return false;
		}
	}

	private async removeOldSettings(): Promise<void> {
		for (const command of EMPTY_SAVED_COMMANDS) {
			const { type } = command;
			if (this.sentTypes.has(type) || !this.connectionAlive()) continue;
			if (!this.hasSaved?.(type)) continue;
			try {
				await this.sendAndWait(command);
			} catch (error) {
				this.logger.warn?.("Cannot remove an old setting of the board", {
					device: this.name,
					type,
					error: String(error),
				});
			}
		}
	}

	private async initializeCrons(): Promise<void> {
		const crons = await this.worker.getCrons();
		if (this.disposed) return;
		if (!crons || Object.keys(crons).length === 0) {
			await this.storage.deleteInternal(CRON_STORAGE_KEY);
			return;
		}
		const now = this.clock.now();
		const existing =
			(await this.storage
				.getInternal(CRON_STORAGE_KEY)
				.then((raw) => parseKvValue<CronStorage>(raw))) ?? {};
		if (this.disposed) return;
		const storage: CronStorage = {};
		for (const [name, expr] of Object.entries(crons)) {
			if (typeof expr !== "string") {
				this.sink.log("warn", `Cron "${name}" has a non-string expression`);
				continue;
			}
			try {
				const prev = existing[name];
				storage[name] = {
					cron: expr,
					nextFireAt:
						prev && prev.cron === expr && prev.nextFireAt > now
							? prev.nextFireAt
							: nextCronTime(expr, now),
				};
			} catch (error) {
				this.sink.log(
					"warn",
					`Invalid cron expression for "${name}" (${expr}): ${
						error instanceof Error ? error.message : String(error)
					}`,
				);
			}
		}
		if (Object.keys(storage).length === 0) {
			await this.storage.deleteInternal(CRON_STORAGE_KEY);
			return;
		}
		await this.storage.putInternal(CRON_STORAGE_KEY, JSON.stringify(storage));
	}

	private async processDueCrons(now: number): Promise<string[]> {
		if (!this.connectionAlive()) return [];
		const schedules =
			(await this.storage
				.getInternal(CRON_STORAGE_KEY)
				.then((raw) => parseKvValue<CronStorage>(raw))) ?? {};
		if (this.disposed) return [];
		if (Object.keys(schedules).length === 0) return [];

		let current: Record<string, string>;
		try {
			current = await this.worker.getCrons();
			if (!current || Object.keys(current).length === 0) current = {};
		} catch {
			current = Object.fromEntries(
				Object.entries(schedules).map(([name, e]) => [name, e.cron]),
			);
		}
		if (this.disposed) return [];

		const { due, updated, invalid } = resolveDueCrons(schedules, current, now);
		for (const name of invalid) {
			this.sink.log(
				"warn",
				`Invalid cron expression for "${name}" (${current[name]}); other crons continue`,
			);
		}

		if (due.length > 0) {
			this.reportUsage({ cronFires: due.length });
		}
		for (const name of due) {
			if (!this.connectionAlive()) break;
			await this.runHandler("onCron", () => this.worker.onCron(name), name);
		}

		// A destroy/disconnect during a handler must not recreate the schedule.
		if (this.disposed) return due;

		if (Object.keys(updated).length > 0) {
			await this.storage.putInternal(CRON_STORAGE_KEY, JSON.stringify(updated));
		} else {
			await this.storage.deleteInternal(CRON_STORAGE_KEY);
		}
		return due;
	}

	private rejectPending(reason: string): void {
		for (const [, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this.pending.clear();
	}
}
