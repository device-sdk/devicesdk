import type { Database } from "bun:sqlite";
import {
	SCRIPT_ERROR_MAX_FRAMES,
	SCRIPT_ERROR_MAX_LENGTH,
	SCRIPT_ERROR_MAX_PER_WINDOW,
	SCRIPT_ERROR_WINDOW_MS,
} from "../foundation/consts";
import type { LogStreamState } from "./logStore";
import { persistAndBroadcastLog } from "./logStore";
import type { RuntimeSocket } from "./types";

/**
 * Observable user-code errors (plans/016 F3.6).
 *
 * A failure in a user handler (onDeviceConnect/onMessage/onCron/RPC), in the
 * bundle import, or in a cron dispatch used to reach only the server journal.
 * It now always lands in `device_logs` as an `error` line and the sanitized
 * summary is stored on the device row (`devices.last_error_*`), so GET
 * /status, the watcher `status` event, MCP status/diagnostics and
 * `devicesdk status` can show it without reading logs.
 *
 * Two constraints shape the output:
 *  - Server paths must not leak: every line (the `Name: message` header too,
 *    which can embed "Cannot find module '/srv/...'") is reduced to basenames,
 *    known install prefixes are removed literally, and the whole text is
 *    truncated.
 *  - A broken script that throws on every message must not fill the DB: the
 *    per-device rate limit mirrors the crash isolation policy (#253) - at most
 *    SCRIPT_ERROR_MAX_PER_WINDOW lines per second, plus one suppression
 *    summary.
 */

export interface ScriptErrorWindow {
	windowStart: number;
	count: number;
	suppressed: number;
}

export interface ScriptErrorSink {
	db: Database;
	deviceId: string;
	watchers: Set<RuntimeSocket>;
	logStream: LogStreamState;
	window: ScriptErrorWindow;
	/**
	 * Absolute prefixes that must never appear in a message (data dir, scripts
	 * root). Removed literally before the generic path reduction runs.
	 */
	redactPrefixes?: readonly string[];
}

export interface PersistScriptErrorResult {
	/** True when an error line (or the suppression summary) reached the DB. */
	persisted: boolean;
	/** True when this error was dropped by the rate limit. */
	suppressed: boolean;
	/** The line written (empty when suppressed). */
	message: string;
	/** Normalized error kind (load, onMessage, onCron, rpc, ...). */
	kind: string;
	/** True when `devices.last_error_*` was updated with this error. */
	lastErrorStored: boolean;
}

export interface DescribeScriptErrorOptions {
	maxLength?: number;
	maxFrames?: number;
	redactPrefixes?: readonly string[];
}

const UNPRINTABLE = "[unprintable error]";

/** Safely converts an arbitrary thrown value to an Error (null-proto safe). */
function toError(error: unknown): Error {
	if (error instanceof Error) return error;
	try {
		return new Error(
			typeof error === "string" ? error : String(error as object),
		);
	} catch {
		return new Error("Unknown error (unstringifiable value)");
	}
}

function basename(path: string): string {
	const clean = path.split("?")[0].split("#")[0];
	const parts = clean.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? path;
}

function safeDecodeUri(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

const FILE_URL_RE = /file:\/\/[^\s)]+/g;
// An absolute path after whitespace, "(", "@", a quote, "=" or ":" (stack
// frames, `Cannot find module '/srv/...'`, `open=/srv/...`). `(?!\/)` keeps
// URLs like `https://example.com` intact. Stops at ")" / quotes / backtick;
// keeps the ":line:column" suffix that follows it.
const ABS_PATH_RE = /(^|[\s(@'"`=:])(\/(?!\/)[^\s()"'`]+)/g;

/**
 * Strips absolute filesystem paths from one line, keeping the basename and the
 * line/column suffix. `node:` and `bun:` specifiers have no leading slash and
 * survive untouched (they carry no install path).
 */
export function sanitizeStackLine(
	line: string,
	redactPrefixes: readonly string[] = [],
): string {
	let text = line;
	// Longest first so a prefix that is a parent of another cannot leave a
	// partial path behind. Only plausible absolute prefixes are used: a short
	// or relative value (a data dir like "." or "data") would redact arbitrary
	// substrings, not just server paths.
	for (const prefix of [...redactPrefixes]
		.filter((prefix) => prefix.length >= 4 && prefix.startsWith("/"))
		.sort((a, b) => b.length - a.length)) {
		text = text.split(prefix).join("");
	}
	return text
		.replace(FILE_URL_RE, (match) =>
			basename(safeDecodeUri(match.replace(/^file:\/\//, ""))),
		)
		.replace(
			ABS_PATH_RE,
			(_match, lead: string, path: string) => `${lead}${basename(path)}`,
		);
}

/**
 * Short, path-free description of a thrown value: `Name: message` plus up to
 * SCRIPT_ERROR_MAX_FRAMES sanitized stack frames, truncated to maxLength.
 * Every operation is defensive: a hostile getter, a non-string message, a
 * Symbol thrown value or a malformed percent-escape in a file URL must never
 * turn an error handler into a second unhandled error.
 */
export function describeScriptError(
	error: unknown,
	options: DescribeScriptErrorOptions = {},
): string {
	const maxLength = options.maxLength ?? SCRIPT_ERROR_MAX_LENGTH;
	const maxFrames = options.maxFrames ?? SCRIPT_ERROR_MAX_FRAMES;
	const prefixes = options.redactPrefixes ?? [];
	try {
		const err = toError(error);
		const header = sanitizeStackLine(`${err.name}: ${err.message}`, prefixes);
		const stack = typeof err.stack === "string" ? err.stack : "";
		const frames = stack
			.split("\n")
			.slice(1, 1 + maxFrames)
			.map((line) => sanitizeStackLine(line.trimEnd(), prefixes));
		if (frames.length > 0 && frames[0].trim() !== header) {
			frames.unshift(header);
		} else if (frames.length === 0) {
			frames.push(header);
		}
		const text = frames.join("\n");
		return text.length > maxLength ? text.slice(0, maxLength) : text;
	} catch {
		return UNPRINTABLE;
	}
}

function writeSummary(
	sink: ScriptErrorSink,
	kind: string,
	suppressed: number,
): void {
	try {
		persistAndBroadcastLog(
			sink.db,
			sink.deviceId,
			sink.watchers,
			sink.logStream,
			"error",
			`[${kind}] suppressed ${suppressed} additional script error(s) in the previous second`,
		);
	} catch {
		// Best-effort summary.
	}
}

/**
 * Emits the "N suppressed" line for the current window and opens a fresh one.
 * Called by the session's short timer so the summary still appears when the
 * script stops throwing (nothing else would ever open the next window).
 */
export function emitSuppressionSummary(
	sink: ScriptErrorSink,
	kind: string,
	now = Date.now(),
): boolean {
	const suppressed = sink.window.suppressed;
	if (suppressed <= 0) return false;
	sink.window.windowStart = now;
	sink.window.count = 0;
	sink.window.suppressed = 0;
	writeSummary(sink, kind, suppressed);
	return true;
}

/**
 * Persists one script error, rate limited per device, and refreshes the
 * device's `last_error_*` columns. Never throws: logging failures must not
 * break the dispatch chain.
 */
export function persistScriptError(
	sink: ScriptErrorSink,
	kind: string,
	error: unknown,
	now = Date.now(),
): PersistScriptErrorResult {
	const window = sink.window;

	if (now - window.windowStart >= SCRIPT_ERROR_WINDOW_MS) {
		const suppressed = window.suppressed;
		window.windowStart = now;
		window.count = 0;
		window.suppressed = 0;
		if (suppressed > 0) writeSummary(sink, kind, suppressed);
	}

	if (window.count >= SCRIPT_ERROR_MAX_PER_WINDOW) {
		window.suppressed++;
		return {
			persisted: false,
			suppressed: true,
			message: "",
			kind,
			lastErrorStored: false,
		};
	}
	window.count++;

	let description: string;
	try {
		description = describeScriptError(error, {
			redactPrefixes: sink.redactPrefixes,
		});
	} catch {
		description = UNPRINTABLE;
	}
	const message = `[${kind}] ${description}`;
	let persisted = false;
	try {
		persistAndBroadcastLog(
			sink.db,
			sink.deviceId,
			sink.watchers,
			sink.logStream,
			"error",
			message,
		);
		persisted = true;
	} catch {
		// persistAndBroadcastLog already swallows DB errors; this is belt and
		// braces so a watcher send failure cannot break dispatch.
	}

	let lastErrorStored = false;
	if (persisted) {
		try {
			sink.db
				.query(
					`UPDATE devices
					 SET last_error_message = ?1, last_error_kind = ?2, last_error_at = ?3
					 WHERE id = ?4`,
				)
				.run(message, kind, now, sink.deviceId);
			lastErrorStored = true;
		} catch {
			// Best-effort: the log line is the durable record.
		}
	}

	return { persisted, suppressed: false, message, kind, lastErrorStored };
}
