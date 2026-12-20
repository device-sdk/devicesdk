import { AsyncLocalStorage } from "node:async_hooks";
import { serializeLogArgs } from "../logFormat.js";
import type { EngineSink } from "./ports.js";

/**
 * AsyncLocalStorage-scoped console capture, shared by the server, the harness
 * and the CLI dev server. The global console is patched once; a call is only
 * persisted when the current async context carries a device context, so host
 * logging (bound to the originals by the server logger) is never captured.
 *
 * The `echo` flag is part of the ALS value, not a module global.
 *
 * F2 crash isolation: install exactly ONE console capture layer (the engine's).
 * The timer wrappers run callbacks in the captured async context; when they
 * need to route a contained error they capture `getActiveCaptureContext()`
 * and re-enter with `runWithLogCapture(context, fn)`, so the sink AND the echo
 * flag are preserved. Never call `installConsoleCapture()` from the server too.
 *
 * Bun 1.3.14 and Node 22+ both propagate ALS through timers, promises and
 * microtasks; `unhandledRejection` does NOT carry the store in Bun (it does in
 * Node), which is why crash isolation still needs timer wrappers.
 */

export interface CaptureContext {
	sink: EngineSink;
	echo: boolean;
	/**
	 * Optional guard for captured async work that outlives its owner (for
	 * example an in-flight handler after `DeviceEngine.dispose()`). When it
	 * returns true the call is dropped and not echoed.
	 */
	isDisposed?: () => boolean;
}

const logSinkStorage = new AsyncLocalStorage<CaptureContext>();

let installed = false;

/** Patches the global console once. Idempotent. */
export function installConsoleCapture(): void {
	if (installed) return;
	installed = true;

	const levels = ["log", "info", "warn", "error", "debug"] as const;
	for (const level of levels) {
		const original = console[level].bind(console);
		console[level] = (...args: unknown[]) => {
			const context = logSinkStorage.getStore();
			if (!context) {
				// Host code (or another capture layer, e.g. a server that
				// patched first): pass through untouched.
				original(...args);
				return;
			}
			if (context.isDisposed?.()) return;
			if (context.echo) original(...args);
			try {
				context.sink.log(level, serializeLogArgs(args));
			} catch {
				// Capture must never break user code.
			}
		};
	}
}

/** The full capture context active in this async context, if any. */
export function getActiveCaptureContext(): CaptureContext | undefined {
	return logSinkStorage.getStore();
}

/** Runs `fn` with console output routed to a sink or a captured context. */
export function runWithLogCapture<T>(context: CaptureContext, fn: () => T): T;
export function runWithLogCapture<T>(
	sink: EngineSink,
	fn: () => T,
	echo?: boolean,
): T;
export function runWithLogCapture<T>(
	sinkOrContext: EngineSink | CaptureContext,
	fn: () => T,
	echo = false,
): T {
	const context =
		"sink" in sinkOrContext && typeof sinkOrContext.sink === "object"
			? sinkOrContext
			: { sink: sinkOrContext, echo };
	return logSinkStorage.run(context as CaptureContext, fn);
}

/**
 * Runs `fn` outside any device-script context so host timers/logs created
 * during a dispatch are not attributed to the device.
 */
export function runOutsideScriptContext<T>(fn: () => T): T {
	return logSinkStorage.exit(fn);
}

/** The sink active in this async context, if any (used by crash isolation). */
export function getActiveLogSink(): EngineSink | undefined {
	return logSinkStorage.getStore()?.sink;
}

/**
 * Adapter for the server's crash-isolation `LogSink` shape. The server can
 * pass this to its uncaught-exception/timer wrappers without importing the
 * engine's sink interface.
 */
export function asLogSink(sink: EngineSink): {
	persistLog(level: string, message: string): void;
} {
	return {
		persistLog: (level, message) => sink.log(level, message),
	};
}
