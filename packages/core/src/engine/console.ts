import { AsyncLocalStorage } from "node:async_hooks";
import { serializeLogArgs } from "../logFormat.js";
import type { EngineSink } from "./ports.js";

/**
 * AsyncLocalStorage-scoped console capture, shared by the server, the harness
 * and the CLI dev server. The global console is patched once; a call is only
 * persisted when the current async context carries a device sink, so host
 * logging (bound to the originals by the server logger) is never captured.
 *
 * Bun 1.3.14 and Node 22+ both propagate ALS through timers, promises and
 * microtasks; `unhandledRejection` does NOT carry the store in Bun (it does in
 * Node), which is why crash isolation still needs timer wrappers.
 */

const logSinkStorage = new AsyncLocalStorage<EngineSink>();

let installed = false;
let echoConsole = false;

export interface ConsoleCaptureOptions {
	/** Print captured lines to the host console as well (CLI dev / debugging). */
	echo?: boolean;
}

export function installConsoleCapture(
	options: ConsoleCaptureOptions = {},
): void {
	echoConsole = options.echo ?? false;
	if (installed) return;
	installed = true;

	const levels = ["log", "info", "warn", "error", "debug"] as const;
	for (const level of levels) {
		const original = console[level].bind(console);
		console[level] = (...args: unknown[]) => {
			const sink = logSinkStorage.getStore();
			if (!sink) {
				// Host code (or another capture layer, e.g. a server that
				// patched first): pass through untouched.
				original(...args);
				return;
			}
			if (echoConsole) original(...args);
			try {
				sink.log(level, serializeLogArgs(args));
			} catch {
				// Capture must never break user code.
			}
		};
	}
}

/** Runs `fn` with console output routed to the given device sink. */
export function runWithLogCapture<T>(sink: EngineSink, fn: () => T): T {
	return logSinkStorage.run(sink, fn);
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
	return logSinkStorage.getStore();
}
