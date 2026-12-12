import type { DeviceCommand, DeviceCommandType } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import { validateDeviceCommandPayload } from "../validation.js";
import { installConsoleCapture, runWithLogCapture } from "./console.js";
import {
	CRON_STORAGE_KEY,
	type CronStorage,
	nextCronTime,
	resolveDueCrons,
} from "./cron.js";
import { assertUserKey, parseKvValue, serializeKvValue } from "./kv.js";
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
	createWorker,
	type EngineEntrypoint,
	type EngineWorker,
} from "./script.js";
import { EngineDeviceSender, type SenderHost } from "./sender.js";

export interface EngineOptions {
	name?: string;
	/** Device-script class. Use loadEntrypoint() to obtain it from a bundle. */
	entrypoint: EngineEntrypoint;
	transport: EngineTransport;
	storage: EngineStorage;
	clock?: EngineClock;
	logger?: EngineLogger;
	sink: EngineSink;
	/** Inter-device RPC dispatcher. Defaults to a clear "not registered" error. */
	bridge?: EngineBridge;
	getVars?: () => Promise<Record<string, string>> | Record<string, string>;
	/** Firmware command list. null/undefined disables the capability gate. */
	capabilities?: EngineCapabilities;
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

const DEFAULT_COMMAND_TIMEOUT_MS = 5000;
const DEFAULT_MAX_PENDING_COMMANDS = 100;

/**
 * Device engine: the shared session semantics for one device script.
 *
 * Owns the per-device FIFO dispatch chain, console capture, cron schedule
 * (UTC, connection-gated, missed slots skipped), inter-device RPC depth,
 * command id/timeout/capability/validation path, KV limits and
 * state/log emissions. It knows nothing about WebSockets, SQLite, Hono or Bun:
 * those arrive through the ports.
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
	private readonly bridge: EngineBridge;
	private readonly getVars: () =>
		| Promise<Record<string, string>>
		| Record<string, string>;
	private readonly capabilities: EngineCapabilities;
	private readonly commandTimeoutMs: number;
	private readonly maxPendingCommands: number;

	private instance!: Record<string, unknown> & {
		crons?: Record<string, string>;
		env: unknown;
	};
	private worker!: EngineWorker;
	private connected = false;
	private chain: Promise<void> = Promise.resolve();
	private pending = new Map<string, PendingCommand>();

	constructor(options: EngineOptions) {
		this.name = options.name ?? "device";
		this.entrypoint = options.entrypoint;
		this.transport = options.transport;
		this.storage = options.storage;
		this.clock = options.clock ?? realClock;
		this.logger = options.logger ?? {};
		this.sink = options.sink;
		this.capabilities = options.capabilities ?? null;
		this.commandTimeoutMs =
			options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
		this.maxPendingCommands =
			options.maxPendingCommands ?? DEFAULT_MAX_PENDING_COMMANDS;
		this.bridge =
			options.bridge ??
			(async (slug) => {
				throw new Error(
					`Device "${slug}" not found in project (no bridge configured)`,
				);
			});
		this.getVars = options.getVars ?? (() => ({}));

		installConsoleCapture({ echo: options.echoConsole ?? false });

		this.device = new EngineDeviceSender(this);
		this.instance = this.createInstance();
		this.worker = createWorker(this.instance, { bridge: this.bridge });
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
			DEVICES: this.baseDevicesProxy(),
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

	private baseDevicesProxy(): unknown {
		return new Proxy(
			{},
			{
				get: (_t, slug) => {
					if (typeof slug !== "string") return undefined;
					return new Proxy(
						{},
						{
							get: (_i, method) => {
								if (typeof method !== "string") return undefined;
								if (method === "then") return undefined;
								return (...args: unknown[]) =>
									this.bridge(slug, method, args, 0);
							},
						},
					);
				},
			},
		);
	}

	// --------------------------------------------------------------- lifecycle

	get isConnected(): boolean {
		return this.connected;
	}

	get now(): number {
		return this.clock.now();
	}

	/** Connects the device: runs onDeviceConnect, then arms crons. */
	connect(): Promise<void> {
		return this.enqueue(async () => {
			if (this.connected) {
				throw new Error(`Device "${this.name}" is already connected`);
			}
			this.connected = true;
			await this.runHandler("onDeviceConnect", () =>
				this.worker.onDeviceConnect(),
			);
			await this.initializeCrons();
		});
	}

	/** Marks the device offline and runs onDeviceDisconnect. */
	disconnect(): Promise<void> {
		return this.enqueue(async () => {
			if (!this.connected) return;
			this.connected = false;
			this.rejectPending("Connection closed");
			await this.runHandler("onDeviceDisconnect", () =>
				this.worker.onDeviceDisconnect(),
			);
		});
	}

	/** Delivers a device event to onMessage (FIFO), resolving pending acks first. */
	deliverMessage(message: DeviceResponse): Promise<void> {
		return this.enqueue(async () => {
			if (!this.connected) {
				throw new Error(
					`Device "${this.name}" is not connected; cannot deliver a message.`,
				);
			}
			await this.runHandler("onMessage", () => this.worker.onMessage(message));
		});
	}

	/**
	 * Transport-side entry point for a frame from the device: resolves a pending
	 * command by id or dispatches onMessage. Returns whether it was an ack.
	 */
	receive(message: DeviceResponse): boolean {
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
				this.runHandler("onMessage", () => this.worker.onMessage(message)),
			);
		}
		return false;
	}

	/** Advances the clock to `now` and fires every due cron (only if connected). */
	tick(now: number): Promise<void> {
		return this.enqueue(async () => {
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
			await this.fireDueCrons();
		});
	}

	/** Advances to a named cron's next fire time and runs onCron(name) once. */
	runCron(name: string): Promise<void> {
		return this.enqueue(async () => {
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
		});
	}

	/** Calls a public script method (harness/CLI entry point). */
	call(method: string, args: unknown[] = []): Promise<unknown> {
		return this.withCapture(() => this.worker.callMethod(method, args, 0));
	}

	/** Inter-device RPC entry point; used by the DEVICES proxy. */
	invokeRemote(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		return this.withCapture(() =>
			this.worker.callMethod(method, args, callDepth),
		);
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

	assertSupported(type: DeviceCommandType): void {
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
		if (!this.connected) throw new Error("Device not connected");
		this.assertSupported(command.type);
		validateDeviceCommandPayload(command);
		this.transport.send(
			{
				...command,
				id: crypto.randomUUID(),
			} as DeviceCommand,
			false,
		);
	}

	sendAndWait(command: Omit<DeviceCommand, "id">): Promise<DeviceResponse> {
		return new Promise<DeviceResponse>((resolve, reject) => {
			if (!this.connected) {
				reject(new Error("No active session"));
				return;
			}
			try {
				this.assertSupported(command.type);
				validateDeviceCommandPayload(command);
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
			const timer = setTimeout(() => {
				this.pending.delete(full.id);
				reject(
					new Error(
						`Timeout: No response from device for command '${command.type}' with id '${full.id}' within 5 seconds.`,
					),
				);
			}, this.commandTimeoutMs);

			this.pending.set(full.id, { resolve, reject, timer });
			try {
				this.transport.send(full, true);
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(full.id);
				reject(error);
			}
		});
	}

	async kvGet<T>(key: string): Promise<T | undefined> {
		assertUserKey(key);
		return parseKvValue<T>(await this.storage.get(key));
	}

	async kvPut<T>(key: string, value: T): Promise<void> {
		assertUserKey(key);
		await this.storage.put(key, serializeKvValue(key, value));
	}

	async kvDelete(key: string): Promise<boolean> {
		assertUserKey(key);
		return this.storage.delete(key);
	}

	persistLog(level: string, message: string): void {
		this.sink.log(level, message);
	}

	emitState(entityId: string, value: unknown): void {
		this.sink.state?.(entityId, value, "user");
	}

	// --------------------------------------------------------------- internals

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.chain.then(fn, fn);
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private withCapture<T>(fn: () => Promise<T>): Promise<T> {
		return runWithLogCapture(this.sink, fn);
	}

	private async runHandler(
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron",
		fn: () => Promise<void>,
		name?: string,
	): Promise<void> {
		try {
			await this.withCapture(fn);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.sink.error?.({
				hook,
				...(name !== undefined ? { name } : {}),
				message,
			});
			this.logger.error?.(
				error,
				`Error in user worker ${hook}${name ? ` (${name})` : ""}`,
				{ device: this.name },
			);
		}
	}

	private async initializeCrons(): Promise<void> {
		const crons = await this.worker.getCrons();
		if (!crons || Object.keys(crons).length === 0) {
			await this.storage.deleteInternal(CRON_STORAGE_KEY);
			return;
		}
		const now = this.clock.now();
		const storage: CronStorage = {};
		for (const [name, expr] of Object.entries(crons)) {
			if (typeof expr !== "string") {
				this.sink.log("warn", `Cron "${name}" has a non-string expression`);
				continue;
			}
			try {
				storage[name] = { cron: expr, nextFireAt: nextCronTime(expr, now) };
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

	private async fireDueCrons(): Promise<void> {
		const schedules =
			(await this.storage
				.getInternal(CRON_STORAGE_KEY)
				.then((raw) => parseKvValue<CronStorage>(raw))) ?? {};
		if (Object.keys(schedules).length === 0) return;

		let current: Record<string, string>;
		try {
			current = await this.worker.getCrons();
			if (!current || Object.keys(current).length === 0) current = {};
		} catch {
			current = Object.fromEntries(
				Object.entries(schedules).map(([name, e]) => [name, e.cron]),
			);
		}

		let due: string[];
		let updated: CronStorage;
		try {
			({ due, updated } = resolveDueCrons(
				schedules,
				current,
				this.clock.now(),
			));
		} catch (error) {
			this.logger.error?.(error, "Error resolving due crons", {
				device: this.name,
			});
			return;
		}

		for (const name of due) {
			await this.runHandler("onCron", () => this.worker.onCron(name), name);
		}

		if (Object.keys(updated).length > 0) {
			await this.storage.putInternal(CRON_STORAGE_KEY, JSON.stringify(updated));
		} else {
			await this.storage.deleteInternal(CRON_STORAGE_KEY);
		}
	}

	private rejectPending(reason: string): void {
		for (const [, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(new Error(reason));
		}
		this.pending.clear();
	}
}

export function createEngine(options: EngineOptions): DeviceEngine {
	return new DeviceEngine(options);
}
