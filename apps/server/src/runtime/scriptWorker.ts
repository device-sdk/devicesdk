/**
 * Entry point of a script worker: one thread that runs the script of one
 * device. The server talks to it through workerProtocol.ts, so a script that
 * blocks or exits only takes this thread with it (see scriptRunner.ts).
 */
import { DeviceEngine, loadEntrypoint } from "@devicesdk/core/engine";
import {
	commandNotSupportedError,
	type FirmwareCapabilityMatrix,
	matrixSupportsCommand,
} from "../foundation/firmwareCapabilities";
import { installScriptLoader } from "../foundation/scriptLoader";
import type { ServerEngineSink } from "./consoleCapture";
import { installCrashIsolation } from "./crashIsolation";
import {
	answerCall,
	type FromWorker,
	type HostCalls,
	PendingCalls,
	type ToWorker,
	toWireError,
	type WorkerCalls,
} from "./workerProtocol";

declare const self: {
	postMessage(message: FromWorker): void;
	onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
};

// A script may replace its globals; the channel must keep working.
const post = self.postMessage.bind(self);
const calls = new PendingCalls();

function callHost<K extends keyof HostCalls>(
	method: K,
	...args: HostCalls[K]["args"]
): Promise<HostCalls[K]["result"]> {
	return calls.start((id) =>
		post({ type: "call", id, method, args } as FromWorker),
	) as Promise<HostCalls[K]["result"]>;
}

let engine: DeviceEngine | null = null;
let firmware: FirmwareCapabilityMatrix | null = null;
let alive = false;

const sink: ServerEngineSink = {
	log: (level, message) => post({ type: "log", level, message }),
	state: (entityId, value) => post({ type: "state", entityId, value }),
	error: ({ hook, name, message, error }) =>
		post({
			type: "scriptError",
			hook,
			name,
			message,
			error: toWireError(error ?? new Error(message)),
		}),
	scriptCrashed: (error) =>
		post({ type: "scriptCrashed", error: toWireError(error) }),
};

const serverLog =
	(level: "debug" | "info" | "warn") =>
	(message: string, context?: Record<string, unknown>) =>
		post({ type: "serverLog", level, message, context });

const logger = {
	debug: serverLog("debug"),
	info: serverLog("info"),
	warn: serverLog("warn"),
	error: (error: unknown, message: string, context?: Record<string, unknown>) =>
		post({
			type: "serverLog",
			level: "error",
			message,
			context,
			error: toWireError(error),
		}),
};

async function load(options: WorkerCalls["load"]["args"][0]): Promise<void> {
	firmware = options.firmware;
	let entrypoint: Awaited<ReturnType<typeof loadEntrypoint>>;
	try {
		installScriptLoader(options.scriptsRoot);
		entrypoint = await loadEntrypoint({
			bundle: options.url,
			className: options.className,
		});
	} catch (error) {
		const wrapped = error instanceof Error ? error : new Error(String(error));
		throw Object.assign(wrapped, { code: "script_load_failed" });
	}
	engine = new DeviceEngine({
		name: options.name,
		entrypoint,
		transport: {
			send: (command, expectsResponse) => {
				if (!alive) throw new Error("Device not connected");
				post({ type: "send", command, expectsResponse });
			},
		},
		storage: {
			get: (key) => callHost("kvGet", key),
			put: (key, value) => callHost("kvPut", key, value),
			delete: (key) => callHost("kvDelete", key),
			getInternal: (key) => callHost("kvGet", key),
			putInternal: (key, value) => callHost("kvPut", key, value),
			deleteInternal: (key) => callHost("kvDelete", key).then(() => undefined),
		},
		logger,
		sink,
		hooks: {
			onUsage: ({ messagesOut, cronFires }) => {
				if (messagesOut || cronFires) {
					post({ type: "usage", messagesOut, cronFires });
				}
			},
		},
		bridge: (device, method, args, callDepth) =>
			callHost("bridge", device, method, args, callDepth),
		getVars: () => callHost("vars"),
		gateCommand: (type) => {
			if (matrixSupportsCommand(firmware, type)) return;
			const { message, ...details } = commandNotSupportedError(firmware, type);
			throw Object.assign(new Error(message), details);
		},
		isConnectionAlive: () => alive,
		hasSaved: (type) => {
			const { local_rules, offline_readings } = firmware?.telemetry ?? {};
			const count =
				type === "configure_local_rules" ? local_rules : offline_readings;
			return (count ?? 0) > 0;
		},
		echoConsole: true,
	});
}

function loaded(): DeviceEngine {
	if (!engine) throw new Error("The device script is not loaded");
	return engine;
}

function run(call: Extract<ToWorker, { type: "call" }>): unknown {
	switch (call.method) {
		case "load":
			return load(...call.args);
		case "connect":
			return loaded().connect();
		case "disconnect":
			return loaded().disconnect();
		case "fireDueCrons":
			return loaded().fireDueCrons(...call.args);
		case "nextCronFireAt":
			return loaded().nextCronFireAt();
		case "invokeRemote":
			return loaded().invokeRemote(...call.args);
		case "methods":
			return loaded().methods();
		case "flush":
			return loaded().flush();
	}
}

self.onmessage = ({ data: message }) => {
	switch (message.type) {
		case "call":
			void answerCall(message.id, async () => run(message), post);
			return;
		case "result":
			calls.settle(message);
			return;
		case "receive":
			engine?.receive(message.message);
			return;
		case "firmware":
			firmware = message.matrix;
			return;
		case "alive":
			alive = message.alive;
			return;
		case "rejectPending":
			engine?.rejectPendingCommands(message.reason);
			return;
		case "ping":
			post({ type: "pong" });
	}
};

// Everything that fails in this thread belongs to its script.
installCrashIsolation({
	logger,
	fallbackSink: {
		persistLog: (level, message) => post({ type: "log", level, message }),
		scriptCrashed: sink.scriptCrashed,
	},
});
