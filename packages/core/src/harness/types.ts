import type { DeviceCommandType } from "../commands.js";
import type { DeviceResponse } from "../responses.js";
import type { DeviceHarness } from "./harness.js";

/**
 * A device-script class as instantiated by the harness. The shape matches what
 * `devicesdk build` emits: a class taking `(ctx, env)` and optionally declaring
 * a `crons` map.
 */
export type HarnessEntrypoint = new (
	ctx: object,
	env: unknown,
) => Record<string, unknown> & { crons?: Record<string, string> };

/** One captured `console.*` call (or `persistLog`) from the script. */
/** A lifecycle/handler error caught by the harness (server logs and continues). */
export interface HarnessError {
	hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron";
	/** Cron name for onCron. */
	name?: string;
	message: string;
	/** Harness clock timestamp. */
	at: number;
}

export interface HarnessLog {
	level: "log" | "info" | "warn" | "error" | "debug" | string;
	message: string;
	/** Harness clock timestamp (see `h.now`), not wall-clock time. */
	at: number;
}

/** One command the script sent through `this.env.DEVICE`. */
export interface RecordedCommand {
	id: string;
	type: DeviceCommandType;
	payload: unknown;
	at: number;
}

/** One call that the script made to another device (`this.env.DEVICES`). */
export interface RecordedCall {
	device: string;
	method: string;
	args: unknown[];
	at: number;
}

/**
 * A pretend device for `this.env.DEVICES`: what each of its methods returns.
 * A function gets the arguments of the call.
 */
export type FakeDevice = Record<string, unknown>;

/** One `this.env.DEVICE.emitState(...)` call. */
export interface StateEmission {
	entityId: string;
	value: unknown;
	at: number;
}

/**
 * Programmable response for one command type. Only the first matching key in
 * `commandResponses` is used (exact command type, no globs).
 *
 * - `response` is merged over the harness default response for that command;
 *   set `type`/`payload` to override.
 * - `error` makes the device answer with `command_error`, which rejects the
 *   pending call with `Device error: <error>`.
 * - `timeout` never answers until `commandTimeoutMs` elapses (then rejects with
 *   the same message the real sender uses).
 * - `delayMs` waits before answering (or erroring).
 */
export interface CommandResponseSpec {
	response?: { type: DeviceResponse["type"]; payload?: unknown };
	error?: string;
	timeout?: boolean;
	delayMs?: number;
}

/** A static spec, or a function that builds one from the recorded command. */
export type CommandResponseSource =
	| CommandResponseSpec
	| ((command: RecordedCommand) => CommandResponseSpec);

export interface HarnessOptions {
	/**
	 * A module specifier (URL or bare specifier) passed to dynamic `import()`,
	 * or an already-loaded module namespace object. The CLI passes a
	 * `file://` URL to the build output. Bare filesystem paths are not
	 * portable across Node and Bun - convert them with `pathToFileURL`.
	 */
	bundle?: string | Record<string, unknown>;
	/** An already-imported class. Takes precedence over `bundle`. */
	entrypoint?: HarnessEntrypoint;
	/** Named export to instantiate. Defaults to the default export, then the
	 * only exported function when the module has exactly one. */
	className?: string;
	/** Project-scoped variables exposed as `this.env.VARS`. */
	vars?: Record<string, string>;
	/**
	 * Shared registry for inter-device RPC. Pass the *same mutable object* to
	 * every harness in the project and add each harness under its device slug:
	 * `const registry = {}; createHarness({devices: registry}); registry.a = ...`.
	 * Lookups happen at call time, so cycles between devices work.
	 * A plain object is a pretend device, see {@link FakeDevice}.
	 */
	devices?: Record<string, DeviceHarness | FakeDevice>;
	/** Command types the simulated firmware implements. Defaults to all. */
	capabilities?: readonly DeviceCommandType[];
	/** Per-command response overrides, keyed by command type. */
	commandResponses?: Record<string, CommandResponseSource>;
	/** Per-step timeout for `connect()`, `message()`, `tick()`, `call()`, ...
	 * Defaults to 5000 ms. */
	stepTimeoutMs?: number;
	/** Timeout for `{timeout:true}` command specs. Defaults to 5000 ms,
	 * deliberately below the default step timeout so a stalled command is
	 * reported as a command timeout, not a generic step timeout. */
	commandTimeoutMs?: number;
	/** Initial value of the controllable clock. Defaults to wall-clock time. */
	now?: number;
	/** Echo captured console output to the real console (default false). */
	echoConsole?: boolean;
	/** Device slug, used only in error messages. Defaults to "device". */
	name?: string;
}

export interface ExpectedCommand {
	type?: string;
	payload?: unknown;
}

export interface ExpectedCall {
	device?: string;
	method?: string;
	args?: unknown[];
}

export interface ExpectedLog {
	level?: string;
	contains: string;
}

/**
 * Expectations evaluated after a scenario step.
 *
 * - `commands` / `logs` compare against what that step produced (or against
 *   everything since the start when the step has no action, only `expect`).
 *   `commands` matches in order and exact count; `logs` requires each entry to
 *   match at least one captured line (extra lines allowed).
 * - `calls` does the same as `commands` for the calls to other devices.
 * - `state` checks the last emitted value for each entity id.
 * - `kv` checks stored values (JSON deep equality).
 * - `error` expects the step to fail. Without it, a thrown error fails the step.
 */
export interface ScenarioExpectation {
	commands?: ExpectedCommand[];
	calls?: ExpectedCall[];
	logs?: ExpectedLog[];
	state?: Record<string, unknown>;
	kv?: Record<string, unknown>;
	error?: string | { contains?: string };
}

export interface ScenarioStep {
	connect?: boolean;
	disconnect?: boolean;
	message?: { type: string; payload?: unknown; id?: string };
	/** A 5-field cron expression (advance to its next occurrence) or an
	 * absolute epoch-millisecond timestamp. */
	tick?: string | number;
	call?: { method: string; args?: unknown[] } | string;
	expect?: ScenarioExpectation;
	/** Free-form label shown in failures and reports. */
	description?: string;
}

/**
 * Declarative, JSON-friendly scenario file (`tests/<device>.scenario.ts` or
 * `.json`). Keep it small: one step per event, expectations inline.
 */
export interface Scenario {
	description?: string;
	vars?: Record<string, string>;
	capabilities?: readonly DeviceCommandType[];
	commandResponses?: Record<string, CommandResponseSpec>;
	/** Other devices of the project: what each method returns. */
	devices?: Record<string, FakeDevice>;
	stepTimeoutMs?: number;
	commandTimeoutMs?: number;
	steps: ScenarioStep[];
}

/**
 * Identity helper that gives scenario files autocomplete. Works in `.ts`
 * scenario files; `.json` files use the same shape without imports.
 */
export function defineScenario(scenario: Scenario): Scenario {
	return scenario;
}
