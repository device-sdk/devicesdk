export const DEVICE_SINGLETON_NAME = "DEVICE";
export const SESSION_COOKIE_NAME = "devicesdk-session";
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

// Absolute lifetime of a CLI token row (cli_tokens.expires_at). The expires_in
// advertised in poll/refresh responses is deliberately shorter (24h) so CLI
// clients refresh well before the row expires - it is the refresh interval,
// not this TTL.
export const CLI_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

// Device logging limits
export const VALID_LOG_LEVELS = [
	"log",
	"info",
	"warn",
	"error",
	"debug",
] as const;
export type LogLevel = (typeof VALID_LOG_LEVELS)[number];
export const LOG_MESSAGE_MAX_LENGTH = 10_000;
export const LOG_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const LOG_MAX_STORED = 1_000;
// Log cleanup runs at most every N writes AND every M ms - whichever is later.
// Each run scans up to LOG_MAX_STORED rows for the overflow DELETE, so we want
// it infrequent. The previous N=10 burned DO rows-read on chatty scripts.
export const LOG_CLEANUP_INTERVAL = 100;
export const LOG_CLEANUP_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

// Observable script errors (plans/016 F3.6). User-code failures are persisted
// to device_logs and summarized in devices.last_error_*; the stack is cut to
// a few frames and stripped of server paths so it stays actionable without
// leaking the install layout. The per-device rate limit matches the crash
// isolation policy (#253): 10 error lines per second plus one suppression
// summary when the next window opens.
export const SCRIPT_ERROR_MAX_LENGTH = 2_000;
export const SCRIPT_ERROR_MAX_FRAMES = 5;
export const SCRIPT_ERROR_MAX_PER_WINDOW = 10;
export const SCRIPT_ERROR_WINDOW_MS = 1_000;

// Entity state persistence (plans/014, F3.5). Values are stored as their JSON
// encoding; oversized values are still broadcast but not persisted. History is
// coalesced per entity, deduped against the previous value (with a periodic
// heartbeat so charts keep anchors), capped per device and pruned by the
// janitor.
export const STATE_VALUE_MAX_LENGTH = 4_096;
export const STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const STATE_MAX_STORED = 10_000; // per device, across all entities
export const STATE_MIN_PERSIST_INTERVAL_MS = 1_000; // per entity coalescing
export const STATE_DEDUPE_HEARTBEAT_MS = 5 * 60 * 1000; // identical value anchor
export const STATE_MAX_WRITES_PER_SECOND = 50; // per device, all entities
export const STATE_MAX_ENTITIES = 256; // per device; further ids are rejected
export const STATE_CLEANUP_INTERVAL = 100;
// Cheap enough to run often: bounded DELETE batches, one per device.
export const STATE_CLEANUP_MIN_INTERVAL_MS = 60_000; // 1 minute
/** Watcher replay is chunked and skips sockets that are not draining. */
export const STATE_REPLAY_BATCH_SIZE = 50;
export const STATE_REPLAY_MAX_BUFFERED_BYTES = 1_048_576;
/**
 * Accepted entity ids: lowercase letters/digits/underscore/dot/dash, starting
 * with a letter or digit, up to 128 chars. This mirrors the declared HA
 * entity ids (`soil_moisture`, `gpio_pin_5`) and is validated before any
 * persistence so a user script cannot write arbitrary keys.
 */
export const STATE_ENTITY_ID_REGEX = /^[a-z0-9][a-z0-9_.-]{0,127}$/;
export const STATE_HISTORY_DEFAULT_LIMIT = 500;
export const STATE_HISTORY_MAX_LIMIT = 2_000;

// Read-only KV inspector (plans/021 I11). Page size and returned value size
// are bounded server-side; larger stored values are truncated and flagged.
export const KV_INSPECTOR_DEFAULT_LIMIT = 50;
export const KV_INSPECTOR_MAX_LIMIT = 100;
export const KV_INSPECTOR_MAX_KEY_LENGTH = 512;
export const KV_INSPECTOR_MAX_PREFIX_LENGTH = 128;
export const KV_INSPECTOR_MAX_CURSOR_LENGTH = 1024;
export const KV_INSPECTOR_MAX_VALUE_BYTES = 4096;

export const JS_IDENTIFIER_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// Canonical platform limit lives in @devicesdk/core; re-exported here so API
// code keeps sourcing constants from one place.
export { MAX_SCRIPT_SIZE_BYTES } from "@devicesdk/core";

// --- Self-hosted resource limits ---
// Generous fixed bounds; they protect the server from runaway scripts and
// unbounded growth, not meter users (there are no plans/tiers).
export const RESOURCE_LIMITS = {
	maxProjects: 100,
	maxDevicesPerProject: 100,
	maxScriptVersionsPerDevice: 20,
	maxApiTokens: 100,
	maxEnvVarsPerProject: 200,
} as const;

/**
 * WebSocket close code used when a new device connection supersedes a stale
 * one for the same device (application-specific range 4000-4999). A device
 * that lost power can leave a half-open "device" socket attached until the
 * runtime reaps it; the connect handler closes any such socket with this code
 * before accepting the replacement so only one device session is ever live.
 */
export const WS_CLOSE_REPLACED = 4001;

/**
 * Close code sent to a device whose first frame does not announce the current
 * handshake protocol + capability list (firmware older than the capabilities
 * handshake, or a mismatched protocol version). The device must be reflashed;
 * the server also records an actionable error in the device log.
 */
export const WS_CLOSE_FIRMWARE_TOO_OLD = 4400;

/** How long a script may block its thread before it is stopped. */
export const DEFAULT_SCRIPT_BLOCK_TIMEOUT_MS = 10_000;
