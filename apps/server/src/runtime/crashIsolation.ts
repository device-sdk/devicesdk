import { LOG_MESSAGE_MAX_LENGTH } from "../foundation/consts";
import { getActiveLogSink, type LogSink } from "./consoleCapture";

/**
 * Crash isolation for in-process user scripts.
 *
 * User scripts share the server process. A `throw` inside a callback they
 * scheduled (for example `setTimeout(() => { throw … })`) must not take down
 * the whole server: when the failure is attributable to a script - the async
 * context carries that script's log sink - it is persisted to `device_logs`
 * as an `error` and the process keeps running. A failure with no attributable
 * script keeps the previous fail-fast policy (`process.exit(1)`) so a
 * corrupted server state is never silently masked.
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
}

export interface CrashIsolationHandle {
	/** Restores the original timer globals and removes process listeners. */
	uninstall(): void;
}

function describeError(error: unknown): string {
	const err = error instanceof Error ? error : new Error(String(error));
	const stack = err.stack ?? `${err.name}: ${err.message}`;
	return stack.length > LOG_MESSAGE_MAX_LENGTH
		? stack.slice(0, LOG_MESSAGE_MAX_LENGTH)
		: stack;
}

/** Persists a script-attributed error; returns false if the write failed. */
function persistScriptError(
	sink: LogSink,
	error: unknown,
	prefix: string,
): boolean {
	try {
		sink.persistLog("error", `${prefix} ${describeError(error)}`);
		return true;
	} catch {
		return false;
	}
}

/**
 * Handler for `uncaughtException`. Returns true when the error was attributed
 * to a script and the process should keep running, false when it exited.
 */
export function handleUncaughtException(
	error: unknown,
	deps: CrashIsolationDeps,
): boolean {
	const sink = getActiveLogSink();
	if (
		sink &&
		persistScriptError(sink, error, "Uncaught error in device script:")
	) {
		deps.logger.error(
			error,
			"Uncaught error attributed to a device script (server kept alive)",
		);
		return true;
	}

	deps.logger.error(error, "Uncaught exception - exiting");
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
	deps.logger.error(
		reason instanceof Error ? reason : new Error(String(reason)),
		"Unhandled promise rejection",
		{ reason: reason instanceof Error ? reason.message : String(reason) },
	);
}

/** Wraps a scheduled callback so script-attributed failures are contained. */
function wrapCallback(
	callback: unknown,
	prefix: string,
	deps: CrashIsolationDeps,
): unknown {
	if (typeof callback !== "function") return callback;
	return (...args: unknown[]) => {
		const sink = getActiveLogSink();
		// Outside a script context keep the original semantics exactly: a
		// throw propagates to the process handler, a rejection stays a
		// rejection. Server timers are not swallowed.
		if (!sink) return callback(...args);

		// If the sink itself cannot persist, fail fast through the same policy
		// as an unattributable exception: report it and exit.
		const onPersistFailure = (error: unknown) => {
			deps.logger.error(
				error,
				"Failed to persist device script error - exiting to avoid a corrupted state",
			);
			(deps.exit ?? ((code: number) => process.exit(code)))(1);
		};

		try {
			const result = callback(...args);
			if (
				result !== null &&
				typeof result === "object" &&
				typeof (result as PromiseLike<unknown>).then === "function"
			) {
				Promise.resolve(result).catch((error: unknown) => {
					if (!persistScriptError(sink, error, prefix)) onPersistFailure(error);
				});
			}
			return result;
		} catch (error) {
			if (!persistScriptError(sink, error, prefix)) onPersistFailure(error);
			return undefined;
		}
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
		g[name] = (...args: unknown[]) => {
			const callback = wrapCallback(
				args[0],
				"Unhandled error in device script timer:",
				deps,
			);
			return original.apply(globalThis, [callback, ...args.slice(1)]);
		};
	}

	const originalMicrotask = g.queueMicrotask;
	if (typeof originalMicrotask === "function") {
		saved.queueMicrotask = originalMicrotask;
		g.queueMicrotask = (callback: unknown) => {
			const wrapped = wrapCallback(
				callback,
				"Unhandled error in device script microtask:",
				deps,
			);
			return originalMicrotask.call(globalThis, wrapped);
		};
	}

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
			for (const [name, original] of Object.entries(saved)) {
				g[name] = original;
			}
		},
	};
}
