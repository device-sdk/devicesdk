import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DeviceCommand, DeviceResponse } from "@devicesdk/core";
import type {
	CallableMethod,
	EngineBridge,
	EngineStorage,
} from "@devicesdk/core/engine";
import type { FirmwareCapabilityMatrix } from "../foundation/firmwareCapabilities";
import type { ServerLogger } from "../foundation/logger";
import type { ServerEngineSink } from "./consoleCapture";
import {
	answerCall,
	type FromWorker,
	fromWireError,
	type HostCalls,
	PendingCalls,
	type ToWorker,
	type WorkerCalls,
} from "./workerProtocol";

/** Pings a blocked script may miss before it is stopped. */
const MAX_MISSED_PINGS = 5;

export interface ScriptRunnerOptions {
	scriptsRoot: string;
	/** file: URL of the stored script. */
	url: string;
	className: string;
	name: string;
	firmware: FirmwareCapabilityMatrix | null;
	/** A device is connected and completed the firmware handshake. */
	alive: boolean;
	/** How long a script may block its thread. */
	blockTimeoutMs: number;
	storage: EngineStorage;
	vars: () => Record<string, string>;
	bridge: EngineBridge;
	sink: ServerEngineSink;
	logger: ServerLogger;
	send: (command: DeviceCommand, expectsResponse: boolean) => void;
	recordUsage: (delta: { messagesOut?: number; cronFires?: number }) => void;
	/** The script blocked its thread or ended it. Not called by dispose(). */
	onCrashed: (error: ScriptCrashedError) => void;
}

/** The thread of a script stopped, so what it was doing is lost. */
export class ScriptCrashedError extends Error {
	readonly code = "script_crashed";
	constructor(message: string) {
		super(message);
		this.name = "ScriptCrashedError";
		// The stack would show the server, not the script.
		this.stack = `${this.name}: ${message}`;
	}
}

/**
 * The script of one device, running in its own thread (scriptWorker.ts). A
 * script that never returns blocks that thread only: the server notices that
 * it stopped answering pings and stops it.
 */
export class ScriptRunner {
	private readonly worker: Worker;
	private readonly calls = new PendingCalls();
	private readonly watchdog: ReturnType<typeof setInterval>;
	private waitingForPong = false;
	private missedPings = 0;
	private stopped = false;
	private connected = false;

	private constructor(private readonly options: ScriptRunnerOptions) {
		this.worker = new Worker(workerEntry(), {
			name: `device-script ${options.name}`,
		});
		this.worker.onmessage = (event: MessageEvent<FromWorker>) =>
			this.onMessage(event.data);
		this.worker.onerror = (event) => {
			event.preventDefault();
			this.crash(`Device script stopped: ${event.message}`);
		};
		this.worker.addEventListener("close", () =>
			this.crash("Device script ended its thread (process.exit?)"),
		);
		this.watchdog = setInterval(
			() => this.checkBlocked(),
			options.blockTimeoutMs / MAX_MISSED_PINGS,
		);
		this.watchdog.unref?.();
	}

	/** Starts a thread and loads the script in it. */
	static async start(options: ScriptRunnerOptions): Promise<ScriptRunner> {
		const runner = new ScriptRunner(options);
		try {
			runner.post({ type: "alive", alive: options.alive });
			await runner.call("load", {
				scriptsRoot: options.scriptsRoot,
				url: options.url,
				className: options.className,
				name: options.name,
				firmware: options.firmware,
			});
		} catch (error) {
			runner.dispose("Device script failed to load");
			throw error;
		}
		return runner;
	}

	/** connect() was called and disconnect() was not. */
	get isConnected(): boolean {
		return this.connected;
	}

	connect(): Promise<undefined> {
		this.connected = true;
		return this.call("connect");
	}

	disconnect(): Promise<undefined> {
		this.connected = false;
		return this.call("disconnect");
	}

	fireDueCrons(now: number): Promise<string[]> {
		return this.call("fireDueCrons", now);
	}

	nextCronFireAt(): Promise<number | null> {
		return this.call("nextCronFireAt");
	}

	invokeRemote(
		method: string,
		args: unknown[],
		callDepth: number,
	): Promise<unknown> {
		return this.call("invokeRemote", method, args, callDepth);
	}

	methods(): Promise<CallableMethod[]> {
		return this.call("methods");
	}

	/** Resolves once the events delivered so far were handled or lost. */
	flush(): Promise<void> {
		return this.call("flush").catch(() => {});
	}

	receive(message: DeviceResponse): void {
		this.post({ type: "receive", message });
	}

	setFirmware(matrix: FirmwareCapabilityMatrix | null): void {
		this.post({ type: "firmware", matrix });
	}

	setAlive(alive: boolean): void {
		this.post({ type: "alive", alive });
	}

	rejectPendingCommands(reason: string): void {
		this.post({ type: "rejectPending", reason });
	}

	/** Ends the thread at once, even in the middle of a handler. */
	dispose(reason: string): void {
		this.stop(new Error(reason));
	}

	private stop(reason: Error): void {
		if (this.stopped) return;
		this.stopped = true;
		this.connected = false;
		clearInterval(this.watchdog);
		this.calls.rejectAll(reason);
		this.worker.terminate();
	}

	private crash(message: string): void {
		if (this.stopped) return;
		const error = new ScriptCrashedError(message);
		this.stop(error);
		this.options.onCrashed(error);
	}

	/**
	 * Counts pings instead of comparing clocks: a computer that wakes up from
	 * sleep must not find that every script was blocked for hours.
	 */
	private checkBlocked(): void {
		if (!this.waitingForPong) {
			this.waitingForPong = true;
			this.post({ type: "ping" });
			return;
		}
		this.missedPings++;
		if (this.missedPings >= MAX_MISSED_PINGS) {
			this.crash(
				`Device script blocked its thread for ${this.options.blockTimeoutMs / 1000} s and was stopped (a loop that never ends?)`,
			);
		}
	}

	private post(message: ToWorker): void {
		if (this.stopped) return;
		this.worker.postMessage(message);
	}

	private call<K extends keyof WorkerCalls>(
		method: K,
		...args: WorkerCalls[K]["args"]
	): Promise<WorkerCalls[K]["result"]> {
		if (this.stopped) {
			return Promise.reject(new Error("Device script is not running"));
		}
		return this.calls.start((id) =>
			this.post({ type: "call", id, method, args } as ToWorker),
		) as Promise<WorkerCalls[K]["result"]>;
	}

	private onMessage(message: FromWorker): void {
		if (this.stopped) return;
		const { sink, logger } = this.options;
		switch (message.type) {
			case "pong":
				this.waitingForPong = false;
				this.missedPings = 0;
				return;
			case "result":
				this.calls.settle(message);
				return;
			case "call":
				void answerCall(
					message.id,
					async () => this.answer(message),
					(result) => this.post(result),
				);
				return;
			case "send":
				try {
					this.options.send(message.command, message.expectsResponse);
				} catch {
					// The connection closed meanwhile; the worker is told to fail
					// its pending commands.
				}
				return;
			case "log":
				sink.log(message.level, message.message);
				return;
			case "state":
				sink.state?.(message.entityId, message.value, "user");
				return;
			case "scriptError":
				sink.error?.({
					hook: message.hook as "onMessage",
					name: message.name,
					message: message.message,
					error: fromWireError(message.error),
				});
				return;
			case "scriptCrashed":
				sink.scriptCrashed?.(fromWireError(message.error));
				return;
			case "usage":
				this.options.recordUsage(message);
				return;
			case "serverLog":
				if (message.level === "error") {
					logger.error(
						message.error ? fromWireError(message.error) : null,
						message.message,
						message.context,
					);
				} else {
					logger[message.level](message.message, message.context);
				}
		}
	}

	private answer(
		call: Extract<FromWorker, { type: "call" }>,
	): Promise<HostCalls[keyof HostCalls]["result"]> {
		const { storage, bridge, vars } = this.options;
		switch (call.method) {
			case "kvGet":
				return storage.get(...call.args);
			case "kvPut":
				return storage.put(...call.args).then(() => undefined);
			case "kvDelete":
				return storage.delete(...call.args);
			case "vars":
				return Promise.resolve(vars());
			case "bridge":
				return bridge(...call.args);
		}
	}
}

/** The Docker image has it as a separate bundle. */
function workerEntry(): string {
	const bundle = process.env.SCRIPT_WORKER_BUNDLE;
	if (bundle && existsSync(bundle)) return bundle;
	return fileURLToPath(new URL("./scriptWorker.ts", import.meta.url));
}
