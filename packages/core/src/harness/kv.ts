/**
 * In-memory KV for the harness - a re-export of the shared engine rules and
 * implementation. The server's `DeviceKv` had a copy of the same limits; the
 * engine now owns them so user-facing behavior cannot drift.
 */
export {
	INTERNAL_KEY_PREFIX,
	MAX_KV_KEY_LENGTH,
	MAX_KV_VALUE_BYTES,
	MemoryKv,
} from "../engine/kv.js";
