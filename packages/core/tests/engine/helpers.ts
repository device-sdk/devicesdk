import type { DeviceCommand, DeviceCommandType } from "../../src/commands.js";
import { DeviceEngine, type EngineHooks } from "../../src/engine/engine.js";
import {
	FakeClock,
	MemorySink,
	MemoryStorage,
} from "../../src/engine/memory.js";
import type { EngineBridge, EngineTransport } from "../../src/engine/ports.js";
import type { EngineEntrypoint } from "../../src/engine/script.js";

/** Fixed fake time: 2026-01-01T00:00:00Z (Thursday). */
export const BASE = Date.UTC(2026, 0, 1, 0, 0, 0);

export class RecordingTransport implements EngineTransport {
	readonly sent: Array<{
		command: DeviceCommand;
		expectsResponse: boolean;
	}> = [];

	send(command: DeviceCommand, expectsResponse: boolean): void {
		this.sent.push({ command, expectsResponse });
	}
}

export interface SetupOptions {
	now?: number;
	capabilities?: readonly DeviceCommandType[];
	bridge?: EngineBridge;
	vars?: Record<string, string>;
	commandTimeoutMs?: number;
	echoConsole?: boolean;
	transport?: EngineTransport;
	sink?: MemorySink;
	storage?: MemoryStorage;
	clock?: FakeClock;
	hooks?: EngineHooks;
	isConnectionAlive?: () => boolean;
}

export interface Setup {
	engine: DeviceEngine;
	clock: FakeClock;
	storage: MemoryStorage;
	sink: MemorySink;
	transport: EngineTransport;
}

/** Creates an engine wired to in-memory adapters and a controllable clock. */
export function setup(
	Script: EngineEntrypoint,
	options: SetupOptions = {},
): Setup {
	const clock = options.clock ?? new FakeClock(options.now ?? BASE);
	const storage = options.storage ?? new MemoryStorage();
	const sink = options.sink ?? new MemorySink(() => clock.now());
	const transport = options.transport ?? new RecordingTransport();
	const engine = new DeviceEngine({
		name: "test-device",
		entrypoint: Script,
		transport,
		storage,
		clock,
		sink,
		bridge: options.bridge,
		getVars: () => ({ ...(options.vars ?? {}) }),
		capabilities: options.capabilities
			? new Set(options.capabilities)
			: undefined,
		commandTimeoutMs: options.commandTimeoutMs,
		echoConsole: options.echoConsole,
		hooks: options.hooks,
		isConnectionAlive: options.isConnectionAlive,
	});
	return { engine, clock, storage, sink, transport };
}

/** Minimal user-script class with an env field (the engine owns construction). */
export function scriptClass(
	handlers: Record<string, unknown>,
): EngineEntrypoint {
	class TestScript {
		env: unknown;
		crons?: Record<string, string>;
		constructor(_ctx: object, env: unknown) {
			this.env = env;
			if (handlers.crons) this.crons = handlers.crons as Record<string, string>;
		}
	}
	// Methods live on the prototype so the engine's own-prototype RPC check
	// accepts them, exactly like a real user script class.
	for (const [name, value] of Object.entries(handlers)) {
		if (name === "crons") continue;
		(TestScript.prototype as unknown as Record<string, unknown>)[name] = value;
	}
	return TestScript as unknown as EngineEntrypoint;
}
