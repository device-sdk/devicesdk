import type {
	EngineClock,
	EngineSink,
	EngineStorage,
	EngineTimer,
} from "./ports.js";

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

interface QueuedTimer {
	at: number;
	fn: () => void;
	cancelled: boolean;
}

/**
 * Controllable clock. `tickTo` (or `setNow`) moves time; scheduled callbacks
 * fire when the new time passes them. The engine itself uses `now`/`setNow`;
 * adapters may use `schedule` for cron timers.
 */
export class FakeClock implements EngineClock {
	private current: number;
	private timers: QueuedTimer[] = [];

	constructor(now = 0) {
		this.current = now;
	}

	now(): number {
		return this.current;
	}

	setNow(now: number): void {
		this.current = now;
	}

	/** Moves time forward and runs every timer due at/before the new time. */
	tickTo(now: number): void {
		if (now < this.current) throw new Error("FakeClock cannot move backwards");
		this.current = now;
		const due = this.timers
			.filter((t) => !t.cancelled && t.at <= now)
			.sort((a, b) => a.at - b.at);
		this.timers = this.timers.filter((t) => !t.cancelled && t.at > now);
		for (const timer of due) timer.fn();
	}

	schedule(delayMs: number, fn: () => void): EngineTimer {
		const timer: QueuedTimer = {
			at: this.current + Math.max(0, delayMs),
			fn,
			cancelled: false,
		};
		this.timers.push(timer);
		return {
			cancel: () => {
				timer.cancelled = true;
			},
		};
	}
}

/** Records logs, state emissions and handler errors with clock timestamps. */
export class MemorySink implements EngineSink {
	readonly logs: Array<{ level: string; message: string; at: number }> = [];
	readonly errors: Array<{
		hook: "onDeviceConnect" | "onDeviceDisconnect" | "onMessage" | "onCron";
		name?: string;
		message: string;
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
