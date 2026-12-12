import type { EngineClock, EngineSink, EngineStorage } from "./ports.js";

/** In-memory EngineStorage (user KV + internal keys kept separately). */
export class MemoryStorage implements EngineStorage {
	private readonly user = new Map<string, string>();
	private readonly internal = new Map<string, string>();

	async get(key: string): Promise<string | undefined> {
		return this.user.get(key);
	}
	async put(key: string, serialized: string): Promise<void> {
		this.user.set(key, serialized);
	}
	async delete(key: string): Promise<boolean> {
		return this.user.delete(key);
	}
	async getInternal(key: string): Promise<string | undefined> {
		return this.internal.get(key);
	}
	async putInternal(key: string, serialized: string): Promise<void> {
		this.internal.set(key, serialized);
	}
	async deleteInternal(key: string): Promise<void> {
		this.internal.delete(key);
	}
	/** Test helper: snapshot of user-visible values. */
	snapshot(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const [key, raw] of this.user) {
			try {
				out[key] = JSON.parse(raw);
			} catch {
				out[key] = raw;
			}
		}
		return out;
	}
}

/**
 * Controllable clock for tests. `setNow` moves time; cron timers are driven by
 * the harness via `DeviceEngine.tick` (the engine does not own timers).
 */
export class FakeClock implements EngineClock {
	private current: number;

	constructor(now = 0) {
		this.current = now;
	}

	now(): number {
		return this.current;
	}

	setNow(now: number): void {
		if (now < this.current) throw new Error("FakeClock cannot move backwards");
		this.current = now;
	}
}

/** Records logs, state emissions and handler errors with clock timestamps. */
export class MemorySink implements EngineSink {
	readonly logs: Array<{ level: string; message: string; at: number }> = [];
	readonly errors: Array<{
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron";
		name?: string;
		message: string;
		error?: unknown;
		at: number;
	}> = [];
	readonly states: Array<{ entityId: string; value: unknown; at: number }> = [];

	constructor(private readonly now: () => number) {}

	log(level: string, message: string): void {
		this.logs.push({ level, message, at: this.now() });
	}

	state(entityId: string, value: unknown): void {
		this.states.push({ entityId, value, at: this.now() });
	}

	error(info: {
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron";
		name?: string;
		message: string;
	}): void {
		this.errors.push({ ...info, at: this.now() });
	}
}
