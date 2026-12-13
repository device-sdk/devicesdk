import { parentPort } from "node:worker_threads";
import {
	DeviceEngine,
	type EngineEntrypoint,
	type EngineSink,
	getActiveCaptureContext,
	getActiveLogSink,
	MAX_CALL_DEPTH,
	MemoryStorage,
} from "@devicesdk/core/engine";

/**
 * Runtime for `devicesdk dev`, bundled and run in a worker thread.
 *
 * Why a worker: a user script runs in-process with the engine (Node), but a
 * synchronous infinite loop must never freeze the CLI or the HTTP/WS server.
 * The parent watchdog terminates and restarts this worker when its heartbeat
 * stops. A process would give stronger memory isolation; a worker keeps the
 * DEVICES registry and message plumbing simple and is enough for dev.
 */

export interface DevWorkerDefinition {
	/** Device slug from devicesdk.ts. */
	slug: string;
	/** User class (named export / default resolved by the generated entry). */
	entrypoint: EngineEntrypoint;
}

export interface DevWorkerOptions {
	devices: Record<string, EngineEntrypoint>;
}

interface WorkerMessage {
	type: "connect" | "disconnect" | "response";
	deviceId?: string;
	capabilities?: string[];
	vars?: Record<string, string>;
	message?: unknown;
}

const engines = new Map<string, DeviceEngine>();
const storages = new Map<string, MemoryStorage>();
const sinkDevices = new WeakMap<EngineSink, string>();
/**
 * Fallback when a worker-level async error has no ALS context. Kept on
 * globalThis so a duplicated bundle/module instance still shares it.
 */
const workerState = globalThis as typeof globalThis & {
	__devWorkerActiveDevice?: string | null;
};
const cronTimers = new Map<string, ReturnType<typeof setTimeout>>();

function post(message: unknown): void {
	parentPort?.postMessage(message);
}

function reportError(error: unknown): void {
	const message =
		error instanceof Error ? (error.stack ?? error.message) : String(error);
	const context = getActiveCaptureContext();
	const sink = context?.sink ?? getActiveLogSink();
	const active = workerState.__devWorkerActiveDevice ?? null;
	const deviceId = sink
		? (sinkDevices.get(sink) ?? active)
		: (active ?? (engines.size > 0 ? [...engines.keys()][0] : null));
	post({ type: "script_error", deviceId, message });
	try {
		sink?.log("error", message);
	} catch {
		// Logging must never re-throw in the crash handler.
	}
}

// Node 22: uncaughtException/unhandledRejection would otherwise terminate the
// worker. Keep the worker alive and report; the parent still has the watchdog
// for a synchronous loop (which prevents this handler from running).
process.on("uncaughtException", reportError);
process.on("unhandledRejection", reportError);

function makeSink(deviceId: string): EngineSink {
	const sink: EngineSink = {
		log: (level, message) => {
			workerState.__devWorkerActiveDevice = deviceId;
			post({ type: "log", deviceId, level, message });
		},
		state: (entityId, value, source) => {
			workerState.__devWorkerActiveDevice = deviceId;
			post({ type: "state", deviceId, entityId, value, source });
		},
		error: (info) => {
			workerState.__devWorkerActiveDevice = deviceId;
			post({
				type: "script_error",
				deviceId,
				hook: info.hook,
				name: info.name,
				message: info.message,
			});
		},
	};
	sinkDevices.set(sink, deviceId);
	return sink;
}

function armCron(deviceId: string): void {
	const previous = cronTimers.get(deviceId);
	if (previous) clearTimeout(previous);
	cronTimers.delete(deviceId);
	const engine = engines.get(deviceId);
	if (!engine?.isConnected) return;

	void engine.nextCronFireAt().then((next) => {
		if (next === null || !engine.isConnected) return;
		const delay = Math.max(next - Date.now(), 0);
		const timer = setTimeout(() => {
			cronTimers.delete(deviceId);
			void engine
				.fireDueCrons(Date.now())
				.catch((error) => reportError(error))
				.finally(() => armCron(deviceId));
		}, delay);
		timer.unref?.();
		cronTimers.set(deviceId, timer);
	});
}

export function startDevWorker(options: DevWorkerOptions): void {
	const definitions = options.devices;
	const onlyDevice = Object.keys(definitions)[0];
	if (onlyDevice) workerState.__devWorkerActiveDevice = onlyDevice;

	const bridge = async (
		slug: string,
		method: string,
		args: unknown[],
		depth: number,
	): Promise<unknown> => {
		if (depth >= MAX_CALL_DEPTH) {
			throw new Error(
				`Inter-device RPC call depth limit (${MAX_CALL_DEPTH}) exceeded. ` +
					"This usually means devices are calling each other in a cycle.",
			);
		}
		const target = engines.get(slug);
		if (!target) throw new Error(`Device "${slug}" is not loaded in dev`);
		return target.invokeRemote(method, args, depth + 1);
	};

	parentPort?.on("message", (raw: WorkerMessage) => {
		if (raw.type === "disconnect") {
			const deviceId = raw.deviceId;
			if (!deviceId) return;
			const timer = cronTimers.get(deviceId);
			if (timer) clearTimeout(timer);
			cronTimers.delete(deviceId);
			void engines.get(deviceId)?.disconnect();
			return;
		}

		if (raw.type === "response") {
			const deviceId = raw.deviceId;
			const engine = deviceId ? engines.get(deviceId) : undefined;
			if (engine && raw.message && typeof raw.message === "object") {
				engine.receive(raw.message as never);
			}
			return;
		}

		if (raw.type === "connect") {
			const deviceId = raw.deviceId;
			if (!deviceId) return;
			const entrypoint = definitions[deviceId];
			if (!entrypoint) {
				post({
					type: "script_error",
					deviceId,
					message: `Unknown device "${deviceId}" in dev bundle`,
				});
				return;
			}
			workerState.__devWorkerActiveDevice = deviceId;
			const existing = engines.get(deviceId);
			if (existing) {
				// Reconnect the same engine instance (KV survives UI reconnects),
				// serially so connect cannot race the disconnect.
				void existing
					.disconnect()
					.then(() => existing.connect())
					.then(() => armCron(deviceId))
					.catch((error) => reportError(error));
				return;
			}
			let storage = storages.get(deviceId);
			if (!storage) {
				storage = new MemoryStorage();
				storages.set(deviceId, storage);
			}
			const engine = new DeviceEngine({
				name: deviceId,
				entrypoint,
				transport: {
					send: (command, expectsResponse) => {
						workerState.__devWorkerActiveDevice = deviceId;
						post({ type: "command", deviceId, command, expectsResponse });
					},
				},
				storage,
				sink: makeSink(deviceId),
				bridge,
				getVars: () => ({ ...(raw.vars ?? {}) }),
				capabilities: raw.capabilities
					? new Set(raw.capabilities as never[])
					: null,
				commandTimeoutMs: 5_000,
				echoConsole: false,
			});
			engines.set(deviceId, engine);
			void engine
				.connect()
				.then(() => armCron(deviceId))
				.catch((error) => {
					post({
						type: "script_error",
						deviceId,
						message: error instanceof Error ? error.message : String(error),
					});
				});
		}
	});

	// Heartbeat is intentionally in the worker event loop: a synchronous user
	// loop blocks it and the parent watchdog restarts the worker.
	// Deliberately ref'd: the worker must stay alive while the parent watches.
	setInterval(() => post({ type: "heartbeat" }), 500);
	post({ type: "ready", devices: Object.keys(definitions) });
}
