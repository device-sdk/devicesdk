import type { DeviceCommand, DeviceCommandType } from "../commands.js";

/**
 * Time source for the engine. Production uses wall-clock time; tests and the
 * harness use a controllable clock. `setNow` is optional and only for clocks
 * that support jumping (the harness clock). Timer ownership stays in the
 * adapter: `nextCronFireAt()` + `fireDueCrons(now)` define the alarm contract.
 */
export interface EngineClock {
	now(): number;
	setNow?(now: number): void;
}

/** The only thing the engine needs from the transport (WS, workerd, memory). */
export interface EngineTransport {
	/**
	 * Sends one already-identified command frame to the device.
	 * `expectsResponse` distinguishes awaited commands from fire-and-forget
	 * ones (the server WS transport ignores it; test transports use it to
	 * decide whether to synthesize an ack).
	 */
	send(command: DeviceCommand, expectsResponse: boolean): void;
}

/**
 * Per-device persistence. User keys and runtime-internal keys (`__internal:`)
 * are separated so the engine enforces the reserved-key rules in one place.
 * Values are JSON strings: the engine serializes once, which keeps the key/
 * value limits and the stored bytes identical across SQLite and memory.
 */
export interface EngineStorage {
	get(key: string): Promise<string | undefined>;
	put(key: string, serialized: string): Promise<void>;
	delete(key: string): Promise<boolean>;
	getInternal(key: string): Promise<string | undefined>;
	putInternal(key: string, serialized: string): Promise<void>;
	deleteInternal(key: string): Promise<void>;
}

/** Subset of the server/host logger the engine needs. */
export interface EngineLogger {
	debug?(message: string, context?: Record<string, unknown>): void;
	info?(message: string, context?: Record<string, unknown>): void;
	warn?(message: string, context?: Record<string, unknown>): void;
	error?(
		error: unknown,
		message: string,
		context?: Record<string, unknown>,
	): void;
}

/** Where device-visible side effects land: logs, state, handler errors. */
export interface EngineSink {
	log(level: string, message: string): void;
	state?(entityId: string, value: unknown, source: string): void;
	/** A lifecycle/handler error the engine caught (the process keeps running). */
	error?(info: {
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron";
		name?: string;
		message: string;
		/** Original thrown value, when available (server keeps stack/code). */
		error?: unknown;
	}): void;
}

/** Inter-device RPC dispatcher. The server resolves slugs in SQLite; tests use a registry. */
export type EngineBridge = (
	targetDeviceSlug: string,
	methodName: string,
	args: unknown[],
	callDepth: number,
) => Promise<unknown>;

/** Runtime clock backed by `Date.now`. */
export const realClock: EngineClock = {
	now: () => Date.now(),
};

/** Command types the caller can simulate. `null`/undefined means no gating. */
export type EngineCapabilities = ReadonlySet<DeviceCommandType> | null;
