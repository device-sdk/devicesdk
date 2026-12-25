import {
	LOG_MESSAGE_MAX_LENGTH,
	SCRIPT_ERROR_MAX_PER_WINDOW,
	SCRIPT_ERROR_WINDOW_MS,
} from "../foundation/consts";
import { getActiveLogSink, type LogSink } from "./consoleCapture";

/**
 * Crash isolation for user scripts.
 *
 * Each script runs in its own worker thread (scriptWorker.ts). A `throw` inside
 * a callback it scheduled (for example `setTimeout(() => { throw … })`) must
 * not stop that thread: the failure is written to `device_logs` as an `error`
 * and the script keeps running. The main thread runs no scripts and keeps a
 * fail-fast policy (`process.exit(1)`), so a corrupted server state is never
 * silently masked.
 *
 * Why both timer wrapping and an `uncaughtException` hook:
 *  - Bun 1.3.14 preserves the AsyncLocalStorage context into a *synchronous*
 *    `uncaughtException` thrown from `setTimeout`/`setInterval`, but NOT into
 *    `unhandledRejection` (async throw / rejected promise). An `async`
 *    callback that rejects therefore has no sink at rejection time.
 *  - The timer wrappers run inside the original async context and can catch
 *    both shapes (synchronous throw and returned/rejected promise), so they
 *    close that gap for scheduled callbacks. Rejections from a *floating*
 *    promise that the script neither returns nor awaits remain un-attributable
 *    and are only logged by the server (non-fatal, as before).
 *
 * Spike result (Bun 1.3.14, Linux): `uncaughtException` from `setTimeout`
 * carries the ALS store; `queueMicrotask` callbacks lose it in the global
 * handler but the wrapper sees it; `unhandledRejection` never carries it.
 */

export interface CrashIsolationDeps {
	logger: {
		error(
			error: unknown,
			message: string,
			context?: Record<string, unknown>,
		): void;
	};
	/** Injected so tests can observe the fail-fast path without exiting. */
	exit?: (code: number) => void;
	/** Where failures without a script context go, instead of exiting. */
	fallbackSink?: LogSink;
}

export interface CrashIsolationHandle {
	/** Restores the original timer globals and removes process listeners. */
	uninstall(): void;
}

// A script that throws on every tick (e.g. a broken setInterval) must not fill
// device_logs: at most SCRIPT_ERROR_MAX_PER_WINDOW error lines per sink per
// window, plus one suppression summary when the next window opens.

interface SinkErrorWindow {
	windowStart: number;
	count: number;
	suppressed: number;
}

const sinkErrorWindows = new WeakMap<LogSink, SinkErrorWindow>();

/**
 * Safely converts an arbitrary thrown value to an Error. A null-prototype
 * object has no toString/valueOf, so String() itself throws - that must not
 * turn a contained script error into a process crash.
 */
function toError(error: unknown): Error {
	if (error instanceof Error) return error;
	try {
		return new Error(
			typeof error === "string" ? error : String(error as object),
		);
	} catch {
		return new Error("Unknown error (unstringifiable value)");
	}
}

function describeError(error: unknown): string {
	const err = toError(error);
	const stack = err.stack ?? `${err.name}: ${err.message}`;
	return stack.length > LOG_MESSAGE_MAX_LENGTH
		? stack.slice(0, LOG_MESSAGE_MAX_LENGTH)
		: stack;
}

type PersistResult = "persisted" | "suppressed" | "failed";

/**
 * Persists a script-attributed error, rate limited per sink. "suppressed"
 * means the rate limit deliberately dropped the line (no server log needed).
 */
function persistScriptError(
	sink: LogSink,
	error: unknown,
	prefix: string,
): PersistResult {
	const now = Date.now();
	let window = sinkErrorWindows.get(sink);
	if (!window || now - window.windowStart >= SCRIPT_ERROR_WINDOW_MS) {
		const suppressed = window?.suppressed ?? 0;
		window = { windowStart: now, count: 0, suppressed: 0 };
		sinkErrorWindows.set(sink, window);
		if (suppressed > 0) {
			try {
				sink.persistLog(
					"error",
					`${prefix} suppressed ${suppressed} additional script error(s) in the previous second`,
				);
			} catch {
				// Best-effort summary.
			}
		}
	}

	if (window.count >= SCRIPT_ERROR_MAX_PER_WINDOW) {
		window.suppressed++;
		return "suppressed";
	}
	window.count++;

	try {
		sink.persistLog("error", `${prefix} ${describeError(error)}`);
		sink.scriptCrashed?.(error);
		return "persisted";
	} catch {
		return "failed";
	}
}

/**
 * Handler for `uncaughtException`. Returns true when the error was attributed
 * to a script and the process should keep running, false when it exited.
 * A failure to write the device log never kills the process: the error is
 * still reported to the server logger.
 */
export function handleUncaughtException(
	error: unknown,
	deps: CrashIsolationDeps,
): boolean {
	const sink = getActiveLogSink() ?? deps.fallbackSink;
	if (sink) {
		const result = persistScriptError(
			sink,
			error,
			"Uncaught error in device script:",
		);
		// A rate-limited error is intentionally dropped; do not add a server
		// log line for every suppressed tick.
		if (result !== "suppressed") {
			deps.logger.error(
				toError(error),
				result === "persisted"
					? "Uncaught error attributed to a device script (server kept alive)"
					: "Uncaught script error could not be persisted (server kept alive)",
			);
		}
		return true;
	}

	deps.logger.error(toError(error), "Uncaught exception - exiting");
	(deps.exit ?? ((code: number) => process.exit(code)))(1);
	return false;
}

/**
 * Handler for `unhandledRejection`. Rejections lose their async context before
 * reaching this handler in Bun 1.3.14, so they cannot be attributed here; they
 * stay non-fatal and are logged. Timer-scheduled rejections are attributed by
 * the wrapper instead.
 */
export function handleUnhandledRejection(
	reason: unknown,
	deps: CrashIsolationDeps,
): void {
	if (
		deps.fallbackSink &&
		persistScriptError(
			deps.fallbackSink,
			reason,
			"Unhandled promise rejection in device script:",
		) !== "failed"
	) {
		return;
	}
	deps.logger.error(toError(reason), "Unhandled promise rejection", {
		reason: reason instanceof Error ? reason.message : describeError(reason),
	});
}

/** Wraps a scheduled callback so script-attributed failures are contained. */
function wrapCallback(
	callback: unknown,
	prefix: string,
	deps: CrashIsolationDeps,
): unknown {
	if (typeof callback !== "function") return callback;
	return function (this: unknown, ...args: unknown[]) {
		const sink = getActiveLogSink();
		// Outside a script context keep the original semantics exactly: a
		// throw propagates to the process handler, a rejection stays a
		// rejection. Server timers are not swallowed.
		if (!sink) return callback.apply(this, args);

		// A log write failure is reported server-side but never kills the
		// process: the script error is already contained.
		const reportFailure = (error: unknown) => {
			deps.logger.error(
				toError(error),
				"Failed to persist device script error (server kept alive)",
			);
		};

		try {
			const result = callback.apply(this, args);
			if (
				result !== null &&
				typeof result === "object" &&
				typeof (result as PromiseLike<unknown>).then === "function"
			) {
				Promise.resolve(result).catch((error: unknown) => {
					if (persistScriptError(sink, error, prefix) === "failed") {
						reportFailure(error);
					}
				});
			}
			return result;
		} catch (error) {
			if (persistScriptError(sink, error, prefix) === "failed") {
				reportFailure(error);
			}
			return undefined;
		}
	};
}

/**
 * Copies own properties (including symbols such as util.promisify.custom)
 * from the original global to the wrapper, so replacing setTimeout/
 * setInterval/setImmediate keeps their API surface. `promisify(setTimeout)`
 * reads exactly that symbol.
 */
function copyOwnProperties(source: object, target: object): void {
	for (const key of Reflect.ownKeys(source)) {
		if (
			key === "prototype" ||
			key === "name" ||
			key === "length" ||
			key === "arguments" ||
			key === "caller"
		) {
			continue;
		}
		try {
			const descriptor = Object.getOwnPropertyDescriptor(source, key);
			if (descriptor) Object.defineProperty(target, key, descriptor);
		} catch {
			// Non-configurable/exotic property - leave the wrapper's own value.
		}
	}
}

/** Handles what nothing else caught in this thread. */
export function installErrorHandlers(
	deps: CrashIsolationDeps,
): CrashIsolationHandle {
	const onUncaught = (error: unknown) => {
		handleUncaughtException(error, deps);
	};
	const onUnhandled = (reason: unknown) => {
		handleUnhandledRejection(reason, deps);
	};
	process.on("uncaughtException", onUncaught);
	process.on("unhandledRejection", onUnhandled);
	return {
		uninstall() {
			process.off("uncaughtException", onUncaught);
			process.off("unhandledRejection", onUnhandled);
		},
	};
}

const TIMER_GLOBALS = ["setTimeout", "setInterval", "setImmediate"] as const;

/**
 * Installs the process error handlers and wraps timer callbacks. Idempotent per
 * call only through the returned handle; callers should uninstall it when
 * tearing the process down (tests).
 */
export function installCrashIsolation(
	deps: CrashIsolationDeps,
): CrashIsolationHandle {
	const g = globalThis as unknown as Record<string, unknown>;
	const saved: Record<string, unknown> = {};

	for (const name of TIMER_GLOBALS) {
		const original = g[name];
		if (typeof original !== "function") continue;
		saved[name] = original;
		const wrapper = function (this: unknown, ...args: unknown[]) {
			const callback = wrapCallback(
				args[0],
				"Unhandled error in device script timer:",
				deps,
			);
			return (original as (...a: unknown[]) => unknown).apply(this, [
				callback,
				...args.slice(1),
			]);
		};
		copyOwnProperties(original, wrapper);
		g[name] = wrapper;
	}

	const originalMicrotask = g.queueMicrotask;
	if (typeof originalMicrotask === "function") {
		saved.queueMicrotask = originalMicrotask;
		const wrapper = function (this: unknown, callback: unknown) {
			const wrapped = wrapCallback(
				callback,
				"Unhandled error in device script microtask:",
				deps,
			);
			return (originalMicrotask as (cb: unknown) => unknown).call(
				this,
				wrapped,
			);
		};
		copyOwnProperties(originalMicrotask, wrapper);
		g.queueMicrotask = wrapper;
	}

	const handlers = installErrorHandlers(deps);

	return {
		uninstall() {
			handlers.uninstall();
			for (const [name, original] of Object.entries(saved)) {
				g[name] = original;
			}
		},
	};
}
