import type { KVInterface } from "../runtime.js";

/** Keys under this prefix are reserved for the runtime (mirrors the server). */
export const INTERNAL_KEY_PREFIX = "__internal:";

/** Canonical platform limits (128 chars, 64 KiB of serialized JSON). */
export const MAX_KV_KEY_LENGTH = 128;
export const MAX_KV_VALUE_BYTES = 64 * 1024;

export function assertUserKey(key: string): void {
	if (key.startsWith(INTERNAL_KEY_PREFIX)) {
		throw new Error(`Key "${key}" is reserved for internal use`);
	}
}

/** Serializes a user value and enforces the 64 KiB limit. */
export function serializeKvValue(key: string, value: unknown): string {
	if (key.length > MAX_KV_KEY_LENGTH) {
		throw new Error(
			`DeviceSDK: kv key exceeds ${MAX_KV_KEY_LENGTH} characters (got ${key.length})`,
		);
	}
	const serialized = JSON.stringify(value ?? null);
	if (byteLength(serialized) > MAX_KV_VALUE_BYTES) {
		throw new Error(
			`DeviceSDK: kv value exceeds ${MAX_KV_VALUE_BYTES} bytes when serialized`,
		);
	}
	return serialized;
}

export function parseKvValue<T>(raw: string | undefined): T | undefined {
	if (raw === undefined || raw === null) return undefined;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return undefined;
	}
}

function byteLength(value: string): number {
	if (typeof TextEncoder !== "undefined") {
		return new TextEncoder().encode(value).length;
	}
	return value.length;
}

/**
 * In-memory, JSON-serialized KV with the exact user-facing rules of the
 * server. Values are cloned on read/write so script mutations cannot leak into
 * the snapshot.
 */
export class MemoryKv implements KVInterface {
	private readonly data = new Map<string, string>();

	async get<T = unknown>(key: string): Promise<T | undefined> {
		assertUserKey(key);
		return parseKvValue<T>(this.data.get(key));
	}

	async put<T>(key: string, value: T): Promise<void> {
		assertUserKey(key);
		this.data.set(key, serializeKvValue(key, value));
	}

	async delete(key: string): Promise<boolean> {
		if (key.startsWith(INTERNAL_KEY_PREFIX)) return false;
		return this.data.delete(key);
	}

	/** Snapshot of every user-visible key (reserved keys are never stored). */
	snapshot(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const [key, raw] of this.data) {
			try {
				out[key] = JSON.parse(raw);
			} catch {
				out[key] = raw;
			}
		}
		return out;
	}

	/** Seed values with the same limits as `put` (tests/fixtures). */
	seed(values: Record<string, unknown>): void {
		for (const [key, value] of Object.entries(values)) {
			assertUserKey(key);
			this.data.set(key, serializeKvValue(key, value));
		}
	}
}
