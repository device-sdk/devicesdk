import type { DeviceCommand } from "../commands.js";
import { nextCronTime } from "../engine/cron.js";
import {
	DeviceEngine,
	type EngineEntrypoint,
	type EngineTransport,
	loadEntrypoint,
} from "../engine/index.js";
import { FakeClock, MemorySink, MemoryStorage } from "../engine/memory.js";
import { assertRpcCallDepth, MAX_CALL_DEPTH } from "../engine/script.js";
import type { DeviceResponse } from "../responses.js";
import { ALL_HARNESS_COMMANDS, defaultResponse } from "./fakeDevice.js";
import type {
	CommandResponseSource,
	CommandResponseSpec,
	FakeDevice,
	HarnessError,
	HarnessLog,
	HarnessOptions,
	RecordedCall,
	RecordedCommand,
	StateEmission,
} from "./types.js";

export { BLOCKED_METHODS, loadEntrypoint } from "../engine/script.js";
export type { HarnessEntrypoint } from "./types.js";
export { MAX_CALL_DEPTH };

/** Raised when a harness step exceeds `stepTimeoutMs`. */
export class HarnessTimeoutError extends Error {
	readonly code = "harness_timeout";
	readonly step: string;
	readonly timeoutMs: number;

	constructor(step: string, timeoutMs: number) {
		super(
			`Harness step "${step}" did not finish within ${timeoutMs}ms. ` +
				"Async code that never settles times out; a synchronous infinite loop " +
				"cannot be interrupted in-process - run the script in a child process (or worker) with a hard kill.",
		);
		this.name = "HarnessTimeoutError";
		this.step = step;
		this.timeoutMs = timeoutMs;
	}
}

/** Raised when the bundle/entrypoint cannot be loaded or instantiated. */
export class HarnessLoadError extends Error {
	readonly code = "harness_load_failed";

	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "HarnessLoadError";
	}
}

/**
 * Transport used by the harness: records every command the script sends and
 * answers awaited commands from `commandResponses` (or a realistic default).
 * Fire-and-forget commands are recorded but never acked, matching firmware.
 */
class HarnessTransport implements EngineTransport {
	engine?: DeviceEngine;
	constructor(private readonly harness: DeviceHarness) {}

	send(command: DeviceCommand, expectsResponse: boolean): void {
		this.harness.recordCommand({
			id: command.id,
			type: command.type,
			payload: command.payload,
			at: this.harness.now,
		});
		if (!expectsResponse) return;
		void this.respond(command);
	}

	private async respond(command: DeviceCommand): Promise<void> {
		const source = this.harness.commandResponses[command.type];
		const spec: CommandResponseSpec =
			typeof source === "function"
				? source({
						id: command.id,
						type: command.type,
						payload: command.payload,
						at: this.harness.now,
					})
				: (source ?? {});

		if (spec.delayMs && spec.delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, spec.delayMs));
		}
		if (spec.timeout) return; // engine's command timeout rejects.
		if (spec.error !== undefined) {
			this.engine?.receive({
				id: command.id,
				type: "command_error",
				payload: { error: spec.error },
			} as DeviceResponse);
			return;
		}
		const base = defaultResponse({
			id: command.id,
			type: command.type,
			payload: command.payload,
			at: this.harness.now,
		});
		const response = spec.response
			? ({ ...base, ...spec.response, id: command.id } as DeviceResponse)
			: base;
		this.engine?.receive(response);
	}
}

async function callFake(
	device: FakeDevice,
	method: string,
	args: unknown[],
): Promise<unknown> {
	if (!Object.hasOwn(device, method)) {
		throw new Error(`Method "${method}" not found`);
	}
	const result = device[method];
	return typeof result === "function" ? result(...args) : result;
}

/**
 * Headless device harness, now a thin test-oriented facade over the shared
 * `DeviceEngine`. Loads a bundle and runs it against fake DEVICE/DEVICES/VARS,
 * a controllable clock and in-memory KV; the engine provides dispatch, cron,
 * RPC depth, console capture, validation and command semantics.
 */
export class DeviceHarness {
	readonly name: string;
	readonly logs: HarnessLog[];
	readonly errors: HarnessError[];
	readonly commands: RecordedCommand[] = [];
	/** Calls to other devices through `this.env.DEVICES`. */
	readonly calls: RecordedCall[] = [];
	readonly state: StateEmission[];
	readonly capabilities: ReadonlySet<string>;
	readonly commandResponses: Record<string, CommandResponseSource>;
	readonly commandTimeoutMs: number;

	private readonly engine: DeviceEngine;
	private readonly clock: FakeClock;
	private readonly storage: MemoryStorage;
	private readonly sink: MemorySink;
	private readonly stepTimeoutMs: number;

	/** @internal use createHarness */
	constructor(cls: EngineEntrypoint, options: HarnessOptions, name: string) {
		this.name = name;
		this.stepTimeoutMs = options.stepTimeoutMs ?? 10_000;
		this.commandTimeoutMs = options.commandTimeoutMs ?? 5000;
		this.clock = new FakeClock(options.now ?? Date.now());
		this.storage = new MemoryStorage();
		this.sink = new MemorySink(() => this.clock.now());
		// Sink arrays must expose the historical shapes.
		this.logs = this.sink.logs;
		this.errors = this.sink.errors;
		this.state = this.sink.states;
		this.capabilities = new Set(
			options.capabilities ?? ALL_HARNESS_COMMANDS,
		) as ReadonlySet<string>;
		this.commandResponses = options.commandResponses ?? {};

		const transport = new HarnessTransport(this);
		this.engine = new DeviceEngine({
			name,
			entrypoint: cls,
			transport,
			storage: this.storage,
			clock: this.clock,
			sink: {
				log: (level, message) => this.sink.log(level, message),
				state: (entityId, value) => this.sink.state(entityId, value),
				error: (info) => this.sink.error(info),
			},
			bridge: (slug, method, args, depth) => {
				this.calls.push({ device: slug, method, args, at: this.clock.now() });
				const target = options.devices?.[slug];
				if (!target) {
					return Promise.reject(
						new Error(
							`Device "${slug}" not found in project (harness registry)`,
						),
					);
				}
				try {
					assertRpcCallDepth(depth);
				} catch (error) {
					return Promise.reject(error);
				}
				return target instanceof DeviceHarness
					? target.invokeRemote(method, args, depth + 1)
					: callFake(target, method, args);
			},
			getVars: () => ({ ...(options.vars ?? {}) }),
			capabilities: this.capabilities as ReadonlySet<DeviceCommand["type"]>,
			commandTimeoutMs: this.commandTimeoutMs,
			echoConsole: options.echoConsole ?? false,
		});
		transport.engine = this.engine;
	}

	get connected(): boolean {
		return this.engine.isConnected;
	}

	/** Current value of the controllable clock (epoch ms). */
	get now(): number {
		return this.clock.now();
	}

	/** Snapshot of user-visible KV values. */
	get kv(): Record<string, unknown> {
		return this.storage.snapshot();
	}

	/** Last emitted value per entity id. */
	get lastState(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const entry of this.state) out[entry.entityId] = entry.value;
		return out;
	}

	/** Cron names and expressions declared by the script. */
	get crons(): Record<string, string> {
		return this.engine.crons;
	}

	/** @internal the user-script instance (tests introspect it). */
	get instance(): Record<string, unknown> {
		return this.engine.scriptInstance;
	}

	recordCommand(command: RecordedCommand): void {
		this.commands.push(command);
	}

	// ------------------------------------------------------------- lifecycle

	async connect(): Promise<void> {
		await this.withStep("onDeviceConnect", () => this.engine.connect());
	}

	async disconnect(): Promise<void> {
		await this.withStep("onDeviceDisconnect", () => this.engine.disconnect());
	}

	async message(message: {
		type: string;
		payload?: unknown;
		id?: string;
	}): Promise<void> {
		const normalized = {
			...message,
			id: message.id ?? `msg-${this.commands.length + 1}`,
		} as DeviceResponse;
		await this.withStep(`onMessage(${message.type})`, () =>
			this.engine.deliverMessage(normalized),
		);
	}

	async tick(input: string | number | Date): Promise<void> {
		const target = this.resolveTickTarget(input);
		await this.withStep(`tick(${String(input)})`, () =>
			this.engine.tick(target),
		);
	}

	async runCron(name: string): Promise<void> {
		await this.withStep(`onCron(${name})`, () => this.engine.runCron(name));
	}

	async call(method: string, args: unknown[] = []): Promise<unknown> {
		return this.withStep(`call(${method})`, () =>
			this.engine.call(method, args),
		);
	}

	/** Inter-device RPC entry point; used by the `DEVICES` proxy. */
	invokeRemote(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		return this.engine.invokeRemote(method, args, callDepth);
	}

	private resolveTickTarget(input: string | number | Date): number {
		if (typeof input === "number") {
			if (!Number.isFinite(input)) {
				throw new Error(`tick: invalid timestamp ${input}`);
			}
			return input;
		}
		if (input instanceof Date) return input.getTime();
		const expr = input.trim();
		if (expr.replace(/^CRON_TZ=\S+\s+/, "").split(/\s+/).length === 5) {
			return nextCronTime(expr, this.now);
		}
		throw new Error(
			`tick: expected a 5-field cron expression, an epoch-ms number, or a Date - got "${input}"`,
		);
	}

	private async withStep<T>(label: string, fn: () => Promise<T>): Promise<T> {
		let settled = false;
		const run = (async () => {
			try {
				return await fn();
			} finally {
				settled = true;
			}
		})();

		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				if (!settled)
					reject(new HarnessTimeoutError(label, this.stepTimeoutMs));
			}, this.stepTimeoutMs);
			(timer as { unref?: () => void }).unref?.();
		});

		try {
			return await Promise.race([run, timeout]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
}

/**
 * Load a bundle (or use an injected class) and instantiate a harness.
 */
export async function createHarness(
	options: HarnessOptions,
): Promise<DeviceHarness> {
	let cls: EngineEntrypoint;
	try {
		cls = (await loadEntrypoint({
			bundle: options.bundle,
			entrypoint: options.entrypoint as EngineEntrypoint | undefined,
			className: options.className,
		})) as EngineEntrypoint;
	} catch (error) {
		throw new HarnessLoadError(
			error instanceof Error ? error.message : String(error),
			{ cause: error },
		);
	}
	const name = options.name ?? "device";
	try {
		return new DeviceHarness(cls, options, name);
	} catch (error) {
		if (error instanceof HarnessLoadError) throw error;
		throw new HarnessLoadError(
			error instanceof Error ? error.message : String(error),
			{ cause: error },
		);
	}
}
