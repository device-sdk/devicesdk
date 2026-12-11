import { AsyncLocalStorage } from "node:async_hooks";

export interface LogSink {
	persistLog(level: string, message: string): void;
}

const logSinkStorage = new AsyncLocalStorage<LogSink>();

let installed = false;

function serialize(args: unknown[]): string {
	try {
		return JSON.stringify(args);
	} catch {
		return JSON.stringify(args.map(String));
	}
}

/**
 * Patches global console once so user-script console.* calls are persisted as
 * device logs and streamed to watchers. User scripts share the server process,
 * so the only per-device routing signal is the async context: dispatchers wrap
 * every user handler call in runWithLogCapture(), and the patched console looks
 * up the active sink. Server-side logging (logger.ts) writes through the saved
 * originals, so it is never captured.
 */
export function installConsoleCapture(): void {
	if (installed) return;
	installed = true;

	const levels = ["log", "info", "warn", "error", "debug"] as const;
	for (const level of levels) {
		const original = console[level].bind(console);
		console[level] = (...args: unknown[]) => {
			original(...args);
			const sink = logSinkStorage.getStore();
			if (sink) {
				try {
					sink.persistLog(level, serialize(args));
				} catch {
					// Log capture must never break user code.
				}
			}
		};
	}
}

/** Runs fn with console.* output routed to the given device log sink. */
export function runWithLogCapture<T>(sink: LogSink, fn: () => T): T {
	return logSinkStorage.run(sink, fn);
}

/**
 * Runs fn outside any script log-capture context. Server-internal timers
 * created while a device dispatch is running must not inherit the script's
 * sink, or a server bug inside them would be attributed to (and swallowed as)
 * a user-script error.
 */
export function runOutsideScriptContext<T>(fn: () => T): T {
	return logSinkStorage.exit(fn);
}

/**
 * Returns the log sink active in the current async context, if any. Used by
 * the crash-isolation hooks to attribute an uncaught error to the device whose
 * script caused it. Returns undefined in server/background contexts.
 */
export function getActiveLogSink(): LogSink | undefined {
	return logSinkStorage.getStore();
}
