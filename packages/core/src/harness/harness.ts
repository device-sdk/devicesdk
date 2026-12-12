import { nextCronTime } from "./cron.js";
import {
	ALL_HARNESS_COMMANDS,
	FakeDevice,
	type HarnessCore,
} from "./fakeDevice.js";
import type { MemoryKv } from "./kv.js";
import { ConsoleCapture } from "./logs.js";
import type {
	CommandResponseSource,
	HarnessEntrypoint,
	HarnessError,
	HarnessLog,
	HarnessOptions,
	RecordedCommand,
	StateEmission,
} from "./types.js";

/** Mirrors `apps/server/src/runtime/rpcConstants.ts`. */
export const BLOCKED_METHODS = [
	"onMessage",
	"onDeviceConnect",
	"onDeviceDisconnect",
	"onCron",
	"onAlarm",
	"getCrons",
	"constructor",
	"env",
	"ctx",
] as const;

export const MAX_CALL_DEPTH = 3;

type UserInstance = Record<string, unknown> & {
	crons?: Record<string, string>;
	env: unknown;
};

interface CronSchedule {
	expr: string;
	nextFireAt: number;
}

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

function cloneValue<T>(value: T): T {
	if (typeof structuredClone === "function") {
		try {
			return structuredClone(value);
		} catch {
			// Fall through for functions/class instances, which cannot be cloned.
		}
	}
	try {
		return JSON.parse(JSON.stringify(value)) as T;
	} catch {
		return value;
	}
}

function makeDevicesProxy(
	registry: Record<string, DeviceHarness>,
	depth: number,
): unknown {
	return new Proxy(
		{},
		{
			get(_target, deviceSlug) {
				if (typeof deviceSlug !== "string") return undefined;
				return new Proxy(
					{},
					{
						get(_inner, methodName) {
							if (typeof methodName !== "string") return undefined;
							if (methodName === "then") return undefined;
							return (...args: unknown[]) => {
								const target = registry[deviceSlug];
								if (!target) {
									return Promise.reject(
										new Error(
											`Device "${deviceSlug}" not found in project (harness registry)`,
										),
									);
								}
								if (depth >= MAX_CALL_DEPTH) {
									return Promise.reject(
										new Error(
											`Inter-device RPC call depth limit (${MAX_CALL_DEPTH}) exceeded. ` +
												"This usually means devices are calling each other in a cycle.",
										),
									);
								}
								return target.invokeRemote(methodName, args, depth + 1);
							};
						},
					},
				);
			},
		},
	);
}

async function loadEntrypoint(
	options: HarnessOptions,
): Promise<HarnessEntrypoint> {
	if (options.entrypoint) return options.entrypoint;

	if (!options.bundle) {
		throw new HarnessLoadError(
			"createHarness needs either `entrypoint` (a class) or `bundle` (a module specifier or namespace).",
		);
	}

	let mod: Record<string, unknown>;
	if (typeof options.bundle === "string") {
		try {
			mod = (await import(options.bundle)) as Record<string, unknown>;
		} catch (error) {
			throw new HarnessLoadError(
				`Failed to import the device bundle "${options.bundle}": ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
	} else {
		mod = options.bundle;
	}

	const exported = Object.keys(mod).join(", ") || "none";
	let cls: unknown;
	if (options.className) {
		cls = mod[options.className] ?? mod.default;
	} else if (typeof mod.default === "function") {
		cls = mod.default;
	} else {
		const fns = Object.values(mod).filter((v) => typeof v === "function");
		cls = fns.length === 1 ? fns[0] : undefined;
	}

	if (typeof cls !== "function") {
		throw new HarnessLoadError(
			options.className
				? `Bundle does not export class "${options.className}" (exports found: ${exported}). Pass the exact className from devicesdk.ts as a named export.`
				: `Bundle does not have a default export or a single named class (exports found: ${exported}). Pass \`className\`.`,
		);
	}
	return cls as HarnessEntrypoint;
}

/**
 * Headless device harness.
 *
 * Loads a `devicesdk build` bundle and runs it against fake DEVICE / DEVICES /
 * VARS bindings, a controllable clock and an in-memory KV. No hardware, no
 * network, no database. Works in Bun and Node; the only runtime-specific call
 * is the dynamic `import()` used to load the bundle.
 *
 * Handlers are serialized FIFO, like the server's per-device dispatch chain,
 * and a throwing lifecycle handler is recorded in `h.errors` while the device
 * stays connected and other crons still run.
 *
 * **RPC depth.** The harness enforces `MAX_CALL_DEPTH` (3) by threading the
 * depth through a scope-bound `this.env`. The server's scriptHost currently
 * binds the scoped method to the raw instance, so its depth counter does not
 * propagate; the harness is therefore stricter and correct, and this divergence
 * is intentional until scriptHost is aligned.
 *
 * **Limitations.** Each harness is single-threaded and not reentrant: call one
 * lifecycle method at a time. `stepTimeoutMs` covers async work, but a
 * synchronous infinite loop cannot be interrupted without a separate process/
 * worker - the CLI runner executes every script in a child process it kills.
 */
export class DeviceHarness implements HarnessCore {
	readonly name: string;
	readonly logs: HarnessLog[] = [];
	/** Handler/lifecycle errors caught and recorded (server logs and continues). */
	readonly errors: HarnessError[] = [];
	readonly commands: RecordedCommand[] = [];
	readonly state: StateEmission[] = [];
	readonly capabilities: ReadonlySet<string>;
	readonly commandResponses: Record<string, CommandResponseSource>;
	readonly commandTimeoutMs: number;

	private readonly instance: UserInstance;
	private readonly device: FakeDevice;
	private readonly env: Record<string, unknown>;
	private readonly registry: Record<string, DeviceHarness>;
	private readonly capture: ConsoleCapture;
	private readonly stepTimeoutMs: number;
	private readonly vars: Record<string, string>;
	private schedules = new Map<string, CronSchedule>();
	private chain: Promise<unknown> = Promise.resolve();
	private commandCounter = 0;
	private messageCounter = 0;
	private _now: number;
	private _connected = false;

	/**
	 * Prefer {@link createHarness}; this constructor exists so the factory can
	 * own bundle loading while the instance owns bindings and state.
	 * @internal
	 */
	constructor(cls: HarnessEntrypoint, options: HarnessOptions, name: string) {
		this.name = name;
		this.stepTimeoutMs = options.stepTimeoutMs ?? 10_000;
		// Below the step timeout: a stalled command reports a command timeout,
		// matching the server's 5 s acknowledgement window.
		this.commandTimeoutMs = options.commandTimeoutMs ?? 5000;
		this._now = options.now ?? Date.now();
		this.vars = { ...(options.vars ?? {}) };
		this.registry = options.devices ?? {};
		this.capabilities = new Set(options.capabilities ?? ALL_HARNESS_COMMANDS);
		this.commandResponses = options.commandResponses ?? {};
		this.capture = new ConsoleCapture(
			this.logs,
			() => this._now,
			options.echoConsole ?? false,
		);
		this.device = new FakeDevice(this);

		const vars = {
			get: async (key: string) => this.vars[key],
			getAll: async () => ({ ...this.vars }),
		};
		this.env = Object.freeze({
			DEVICE: this.device,
			DEVICES: makeDevicesProxy(this.registry, 0),
			VARS: vars,
		});

		try {
			this.instance = new cls({}, this.env) as UserInstance;
		} catch (error) {
			throw new HarnessLoadError(
				`Failed to instantiate "${name}": ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
	}

	get connected(): boolean {
		return this._connected;
	}

	/** Current value of the controllable clock (epoch ms). */
	get now(): number {
		return this._now;
	}

	/** Snapshot of user-visible KV values. */
	get kv(): Record<string, unknown> {
		return (this.device.kv as MemoryKv).snapshot();
	}

	/** Last emitted value per entity id. */
	get lastState(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const entry of this.state) out[entry.entityId] = entry.value;
		return out;
	}

	/** Cron names and expressions declared by the script. */
	get crons(): Record<string, string> {
		return { ...(this.instance.crons ?? {}) };
	}

	// ---------------------------------------------------------- HarnessCore

	nextCommandId(): string {
		this.commandCounter += 1;
		return `cmd-${this.commandCounter}`;
	}

	recordCommand(command: RecordedCommand): void {
		this.commands.push(command);
	}

	recordLog(level: string, message: string): void {
		this.logs.push({ level, message, at: this._now });
	}

	recordError(
		hook: HarnessError["hook"],
		message: string,
		name?: string,
	): void {
		this.errors.push({
			hook,
			...(name !== undefined ? { name } : {}),
			message,
			at: this._now,
		});
	}

	/** FIFO serialization matching the server's per-device dispatch chain. */
	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.chain.then(fn, fn);
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	recordState(entityId: string, value: unknown): void {
		this.state.push({
			entityId,
			value: cloneValue(value),
			at: this._now,
		});
	}

	// ------------------------------------------------------------- lifecycle

	/** Mark the device connected and run `onDeviceConnect`, then arm crons. */
	async connect(): Promise<void> {
		return this.enqueue(async () => {
			if (this._connected) {
				throw new Error(`Harness "${this.name}" is already connected`);
			}
			await this.withStep("onDeviceConnect", async () => {
				this._connected = true;
				try {
					await this.invokeLifecycle("onDeviceConnect");
				} catch (error) {
					this.recordError(
						"onDeviceConnect",
						error instanceof Error ? error.message : String(error),
					);
				}
				this.armCrons();
			});
		});
	}

	/** Mark the device offline and run `onDeviceDisconnect`. Idempotent. */
	async disconnect(): Promise<void> {
		return this.enqueue(async () => {
			if (!this._connected) return;
			this._connected = false;
			this.schedules.clear();
			await this.withStep("onDeviceDisconnect", async () => {
				try {
					await this.invokeLifecycle("onDeviceDisconnect");
				} catch (error) {
					this.recordError(
						"onDeviceDisconnect",
						error instanceof Error ? error.message : String(error),
					);
				}
			});
		});
	}

	/** Deliver a device event to `onMessage`. Requires a connected device. */
	async message(message: {
		type: string;
		payload?: unknown;
		id?: string;
	}): Promise<void> {
		return this.enqueue(async () => {
			this.assertConnected("message");
			const normalized = {
				...message,
				id: message.id ?? `msg-${++this.messageCounter}`,
			};
			await this.withStep(`onMessage(${message.type})`, async () => {
				try {
					await this.invokeLifecycle("onMessage", normalized);
				} catch (error) {
					this.recordError(
						"onMessage",
						error instanceof Error ? error.message : String(error),
					);
				}
			});
		});
	}

	/**
	 * Advance the controllable clock and fire due crons (only while connected).
	 * `input` is a 5-field cron expression (advance to its next occurrence), an
	 * absolute epoch-ms timestamp, or a `Date`. Slots skipped by a large jump
	 * are not replayed: each due cron fires once and reschedules after `now`.
	 */
	async tick(input: string | number | Date): Promise<void> {
		return this.enqueue(async () => {
			const target = this.resolveTickTarget(input);
			if (target <= this._now) {
				throw new Error(
					`tick target (${new Date(target).toISOString()}) must be after the current harness time (${new Date(this._now).toISOString()})`,
				);
			}
			await this.withStep(`tick(${String(input)})`, async () => {
				this._now = target;
				if (!this._connected) return;
				await this.fireDueCrons();
			});
		});
	}

	/**
	 * Advance to a named cron's next fire time and run `onCron(name)` exactly
	 * once. Used by the CLI smoke runner and handy in scripts that care about a
	 * single schedule.
	 */
	async runCron(name: string): Promise<void> {
		return this.enqueue(async () => {
			this.assertConnected(`cron "${name}"`);
			const entry = this.schedules.get(name);
			if (!entry) {
				throw new Error(
					`Cron "${name}" is not scheduled (declared: ${Object.keys(this.crons).join(", ") || "none"}; invalid expressions are skipped with a warning log)`,
				);
			}
			await this.withStep(`onCron(${name})`, async () => {
				if (entry.nextFireAt > this._now) this._now = entry.nextFireAt;
				// Skip missed slots: always compute the next fire after the new now.
				entry.nextFireAt = nextCronTime(entry.expr, this._now);
				try {
					await this.invokeLifecycle("onCron", name);
				} catch (error) {
					this.recordError(
						"onCron",
						error instanceof Error ? error.message : String(error),
						name,
					);
				}
			});
		});
	}

	/** Call a public (non-lifecycle, non-blocked) method on the script. */
	async call(method: string, args: unknown[] = []): Promise<unknown> {
		return this.withStep(`call(${method})`, () =>
			this.callUserMethod(method, args, 0),
		);
	}

	/** Inter-device RPC entry point; used by the `DEVICES` proxy. */
	async invokeRemote(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		return this.callUserMethod(method, args, callDepth);
	}

	// --------------------------------------------------------------- internals

	private assertConnected(what: string): void {
		if (!this._connected) {
			throw new Error(
				`Device "${this.name}" is not connected; cannot deliver ${what}. Call h.connect() first.`,
			);
		}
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
		if (expr.split(/\s+/).length === 5) {
			return nextCronTime(expr, this._now);
		}
		throw new Error(
			`tick: expected a 5-field cron expression, an epoch-ms number, or a Date - got "${input}"`,
		);
	}

	private armCrons(): void {
		this.schedules = new Map();
		const crons = this.instance.crons ?? {};
		for (const [name, expr] of Object.entries(crons)) {
			if (typeof expr !== "string") {
				this.recordLog("warn", `Cron "${name}" has a non-string expression`);
				continue;
			}
			try {
				this.schedules.set(name, {
					expr,
					nextFireAt: nextCronTime(expr, this._now),
				});
			} catch (error) {
				this.recordLog(
					"warn",
					`Invalid cron expression for "${name}" (${expr}): ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	private async fireDueCrons(): Promise<void> {
		const due = [...this.schedules.entries()].filter(
			([, entry]) => entry.nextFireAt <= this._now,
		);
		for (const [name, entry] of due) {
			entry.nextFireAt = nextCronTime(entry.expr, this._now);
			try {
				await this.invokeLifecycle("onCron", name);
			} catch (error) {
				// Parity with the server: one failing cron is logged and the
				// remaining due crons still run.
				this.recordError(
					"onCron",
					error instanceof Error ? error.message : String(error),
					name,
				);
			}
		}
	}

	private async invokeLifecycle(
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron",
		arg?: unknown,
	): Promise<void> {
		const fn = this.instance[hook];
		if (typeof fn !== "function") return;
		await (fn as (...a: unknown[]) => unknown).call(this.instance, arg);
	}

	private async callUserMethod(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		if ((BLOCKED_METHODS as readonly string[]).includes(method)) {
			throw new Error(`Cannot call "${method}" remotely`);
		}
		const proto = Object.getPrototypeOf(this.instance);
		if (!proto || !Object.hasOwn(proto, method)) {
			throw new Error(`Method "${method}" not found`);
		}
		const fn = this.instance[method];
		if (typeof fn !== "function") {
			throw new Error(`Method "${method}" not found`);
		}

		const scopedEnv = Object.freeze({
			...(this.instance.env as object),
			DEVICES: makeDevicesProxy(this.registry, callDepth),
		});
		const scopedTarget: Record<string, unknown> = new Proxy(this.instance, {
			get(target, prop) {
				if (prop === "env") return scopedEnv;
				const value = target[prop as keyof typeof target];
				// Bind to the proxy, not the raw instance: `this.env` inside the
				// method must resolve to the depth-scoped env, otherwise nested
				// DEVICES calls would restart at depth 0 and never hit the limit.
				return typeof value === "function" ? value.bind(scopedTarget) : value;
			},
		});
		return await (scopedTarget[method] as (...a: unknown[]) => unknown)(
			...args,
		);
	}

	private async withStep<T>(
		label: string,
		fn: () => T | Promise<T>,
	): Promise<T> {
		this.capture.enter();
		let settled = false;
		const run = (async () => {
			try {
				return await fn();
			} finally {
				settled = true;
				this.capture.exit();
			}
		})();

		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				// A hung script would otherwise keep console patched forever.
				if (!settled) this.capture.exit();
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
 *
 * @example
 * const h = await createHarness({
 *   bundle: pathToFileURL("…/.devicesdk/build/thermostat.js").href,
 *   className: "Thermostat",
 *   vars: { TARGET: "21" },
 * });
 * await h.connect();
 * await h.message({ type: "temperature_result", payload: { celsius: 21.4 } });
 */
export async function createHarness(
	options: HarnessOptions,
): Promise<DeviceHarness> {
	const cls = await loadEntrypoint(options);
	const name = options.name ?? "device";
	return new DeviceHarness(cls, options, name);
}

export { loadEntrypoint };
