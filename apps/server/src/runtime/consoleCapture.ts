import {
	type EngineSink,
	getActiveCaptureContext,
	installConsoleCapture as installEngineConsoleCapture,
	runOutsideScriptContext as runEngineOutsideScriptContext,
	runWithLogCapture as runEngineWithLogCapture,
} from "@devicesdk/core/engine";

/**
 * Server adapter for the engine's console capture.
 *
 * There is exactly ONE console patch: the engine's. This module only maps the
 * server's historical `LogSink` shape (`persistLog`) to the engine sink and
 * keeps a stable adapter per engine sink, so the crash-isolation rate-limit
 * window (a WeakMap keyed by LogSink) is not reset on every lookup.
 */
export interface LogSink {
	persistLog(level: string, message: string): void;
	/** An async script failure contained by the crash isolation. */
	scriptCrashed?(error: unknown): void;
}

/** Engine sink plus the server-only crash notification. */
export interface ServerEngineSink extends EngineSink {
	scriptCrashed?(error: unknown): void;
}

const engineSinks = new WeakMap<LogSink, EngineSink>();
const logSinks = new WeakMap<EngineSink, LogSink>();

function toEngineSink(sink: LogSink): EngineSink {
	let adapted = engineSinks.get(sink);
	if (!adapted) {
		adapted = {
			log: (level, message) => sink.persistLog(level, message),
		};
		engineSinks.set(sink, adapted);
	}
	return adapted;
}

function toLogSink(sink: ServerEngineSink): LogSink {
	let adapted = logSinks.get(sink);
	if (!adapted) {
		adapted = {
			persistLog: (level, message) => sink.log(level, message),
			scriptCrashed: (error) => sink.scriptCrashed?.(error),
		};
		logSinks.set(sink, adapted);
	}
	return adapted;
}

/** Installs the engine console patch (idempotent). */
export function installConsoleCapture(): void {
	installEngineConsoleCapture();
}

export function runWithLogCapture<T>(
	sink: LogSink,
	fn: () => T,
	echo = false,
): T {
	return runEngineWithLogCapture(toEngineSink(sink), fn, echo);
}

export function runOutsideScriptContext<T>(fn: () => T): T {
	return runEngineOutsideScriptContext(fn);
}

/**
 * The LogSink for the active engine context. Stable per engine sink, which is
 * what the crash-isolation rate limiter keys on.
 */
export function getActiveLogSink(): LogSink | undefined {
	const context = getActiveCaptureContext();
	return context ? toLogSink(context.sink) : undefined;
}
