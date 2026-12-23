import WebSocket from "ws";
import { classifyTransportError, getWatchUrl, type LogEntry } from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import {
	emitEvent,
	emitJsonError,
	emitJsonSuccess,
	isJsonMode,
} from "../output.js";
import { loadConfig } from "../utils.js";

interface LogsOptions {
	tail: boolean;
	lines: number;
	level?: string;
	config?: string;
	json?: boolean;
}

const LEVEL_COLORS: Record<string, string> = {
	log: "\x1b[36m",
	info: "\x1b[36m",
	warn: "\x1b[33m",
	error: "\x1b[31m",
	debug: "\x1b[90m",
};
const RESET = "\x1b[0m";

const RECONNECT_INITIAL_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_MIN_LIFETIME_MS = 5_000;

const VALID_LOG_LEVELS = new Set(["log", "info", "warn", "error", "debug"]);
const DEFAULT_LINES = 50;

function formatMessage(message: string): string {
	try {
		const parsed = JSON.parse(message);
		if (Array.isArray(parsed)) {
			return parsed
				.map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
				.join(" ");
		}
		return message;
	} catch {
		return message;
	}
}

export function formatLogLine(entry: LogEntry): string {
	const ts = new Date(entry.created_at).toLocaleTimeString(undefined, {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		fractionalSecondDigits: 3,
	});
	const useColor = process.stdout.isTTY === true;
	const color = useColor ? (LEVEL_COLORS[entry.level] ?? "") : "";
	const reset = useColor && color ? RESET : "";
	const level = entry.level.toUpperCase().padEnd(5);
	return `${ts}  ${color}[${level}]${reset}  ${formatMessage(entry.message)}`;
}

interface WatcherFrame {
	event: string;
	data?: LogEntry | { connected: boolean; connectedSince: number | null };
	replay?: boolean;
}

interface SessionResult {
	exitCode: number;
	reason?: string;
	code?: string;
	hint?: string;
}

interface SessionState {
	tail: boolean;
	level?: string;
	lines: number;
	token: string;
	projectId: string;
	deviceId: string;
	json: boolean;
	seenIds: Set<string>;
	bufferedHistory: LogEntry[];
	historyComplete: boolean;
	reconnectAttempts: number;
	reconnectDelay: number;
	openedAt?: number;
	finished: boolean;
	currentSocket?: WebSocket;
	pendingClassification?: Promise<void>;
	resolve: (result: SessionResult) => void;
}

function isLogEntry(d: unknown): d is LogEntry {
	return (
		d !== null &&
		typeof d === "object" &&
		"id" in d &&
		typeof (d as LogEntry).id === "string" &&
		"level" in d &&
		typeof (d as LogEntry).level === "string" &&
		"message" in d &&
		typeof (d as LogEntry).message === "string" &&
		"created_at" in d &&
		typeof (d as LogEntry).created_at === "number"
	);
}

function finish(state: SessionState, result: SessionResult): void {
	if (state.finished) return;
	state.finished = true;
	if (state.currentSocket) {
		try {
			state.currentSocket.close();
		} catch {
			/* already closing */
		}
	}
	state.resolve(result);
}

/**
 * Open one WebSocket to the watcher endpoint. Replaces the polling-based
 * `--tail` loop that retired in May 2026 - see the comment block on
 * `BaseDevice.getLogs` in apps/api/src/durableObjects/lib/device.ts.
 *
 * Non-tail mode: collect replay frames, print on `history_complete`, finish 0.
 * Tail mode: print replay then keep the socket open; reconnect with
 * exponential backoff (1 s → 30 s) up to MAX_RECONNECT_ATTEMPTS times before
 * finishing non-zero.
 */
async function openSession(state: SessionState): Promise<void> {
	if (state.finished) return;
	const pending = state.pendingClassification;
	if (pending) await pending;
	if (state.finished) return;

	const url = await getWatchUrl(state.projectId, state.deviceId, {
		backfillLimit: state.lines,
		backfillLevel: state.level,
	});
	const ws = new WebSocket(url, {
		headers: { Authorization: `Bearer ${state.token}` },
		// A server that accepts TCP but never upgrades would otherwise hang
		// `logs --tail` forever (the HTTP request timeout does not cover the
		// WebSocket handshake).
		handshakeTimeout: 10_000,
	});
	state.currentSocket = ws;

	ws.on("open", () => {
		state.openedAt = Date.now();
		state.pendingClassification = undefined;
		// Only the backoff delay resets here. The attempt budget resets in the
		// close handler once a connection has proven itself by surviving a
		// minimum lifetime - a server that opens and immediately closes must
		// not reset the budget on every open (that loops forever).
		state.reconnectDelay = RECONNECT_INITIAL_MS;
		state.bufferedHistory = [];
		state.historyComplete = false;
	});

	ws.on("unexpected-response", (_req, res) => {
		const status = res.statusCode ?? 0;
		const retryAfter = res.headers["retry-after"];
		const headerHint = retryAfter ? ` (Retry-After: ${retryAfter})` : "";
		if (status === 401 || status === 403) {
			finish(state, {
				exitCode: EXIT.GENERIC,
				reason: `Watcher upgrade failed: ${status} ${res.statusMessage ?? ""}${headerHint}\n  Run \`devicesdk login\` to re-authenticate.`,
			});
		} else if (status === 429) {
			// Rate-limited at the edge or by the cross-route block list. Retrying
			// from the same client just deepens the burn that triggered the block
			// in the first place - terminate and let the operator decide when
			// to come back. Honour `Retry-After` in the surfaced message.
			finish(state, {
				exitCode: EXIT.GENERIC,
				reason: `Rate limited: ${status} ${res.statusMessage ?? ""}${headerHint}\n  Wait for the period above to elapse before retrying.`,
			});
		} else if (!state.json) {
			// Non-auth, non-rate-limit failure - let close fire and reconnect path
			// handle it. Suppress stderr in JSON mode so the only output is the
			// final JSON (or NDJSON) document; the close handler will emit a
			// `logs_session_error` record describing the failure.
			console.error(
				`✗ Watcher upgrade failed: ${status} ${res.statusMessage ?? ""}${headerHint}`,
			);
		}
	});

	ws.on("message", (raw) => {
		let frame: WatcherFrame;
		try {
			frame = JSON.parse(raw.toString()) as WatcherFrame;
		} catch {
			return;
		}

		if (frame.event === "log" && isLogEntry(frame.data)) {
			const entry = frame.data;
			if (state.seenIds.has(entry.id)) return;
			state.seenIds.add(entry.id);
			// Bound memory in long-running --tail sessions. Only ids within a
			// reconnect's backfill-replay window can collide, so evicting the
			// oldest beyond a generous cap never produces a duplicate in practice.
			if (state.seenIds.size > 5000) {
				const oldest = state.seenIds.values().next().value;
				if (oldest !== undefined) state.seenIds.delete(oldest);
			}

			if (frame.replay && !state.historyComplete) {
				state.bufferedHistory.push(entry);
			} else if (state.json) {
				// In tail+json mode, stream live entries as NDJSON immediately.
				emitEvent("log", { entry });
			} else {
				console.log(formatLogLine(entry));
			}
		} else if (frame.event === "history_complete") {
			state.historyComplete = true;
			if (state.json) {
				// Non-tail json: emit the standard { ok, command, data: { entries } }
				// envelope. Tail json: replay history as NDJSON, then keep streaming.
				if (state.tail) {
					for (const entry of state.bufferedHistory) {
						emitEvent("log", { entry, replay: true });
					}
					state.bufferedHistory = [];
				} else {
					emitJsonSuccess({
						projectId: state.projectId,
						deviceId: state.deviceId,
						entries: state.bufferedHistory,
					});
					state.bufferedHistory = [];
					finish(state, { exitCode: EXIT.SUCCESS });
				}
			} else {
				for (const entry of state.bufferedHistory) {
					console.log(formatLogLine(entry));
				}
				state.bufferedHistory = [];
				if (!state.tail) {
					if (state.seenIds.size === 0) {
						console.log("No logs found.");
					}
					finish(state, { exitCode: EXIT.SUCCESS });
				}
			}
		}
		// `event === "status"` and `event === "state"` ignored.
	});

	const handleClose = () => {
		state.currentSocket = undefined;
		if (state.finished) return;
		const pending = state.pendingClassification;
		state.pendingClassification = undefined;
		const proceedClose = () => {
			if (state.finished) return;
			if (!state.tail) {
				finish(state, {
					exitCode: EXIT.GENERIC,
					reason: "Connection closed before logs were received.",
				});
				return;
			}

			// A connection that survived the minimum lifetime was healthy - treat
			// its death as a fresh start. Short-lived connections (server opens
			// then immediately closes) count against the budget. Clear openedAt
			// once consumed: otherwise the next five failed connects (no open)
			// would each see the old timestamp and reset the budget forever.
			const openedAt = state.openedAt;
			state.openedAt = undefined;
			if (
				openedAt !== undefined &&
				Date.now() - openedAt >= RECONNECT_MIN_LIFETIME_MS
			) {
				state.reconnectAttempts = 0;
			}
			state.reconnectAttempts++;
			if (state.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
				finish(state, {
					exitCode: EXIT.GENERIC,
					reason: `Failed to reconnect after ${MAX_RECONNECT_ATTEMPTS} attempts.`,
				});
				return;
			}

			const delay = state.reconnectDelay;
			state.reconnectDelay = Math.min(
				state.reconnectDelay * 2,
				RECONNECT_MAX_MS,
			);
			setTimeout(() => void openSession(state), delay);
		};
		if (pending) {
			void pending.then(() => proceedClose());
		} else {
			proceedClose();
		}
	};

	ws.on("close", handleClose);
	ws.on("error", (err: Error) => {
		// A handshake timeout on a one-shot `logs` run is worth surfacing
		// directly instead of folding into the reconnect loop. In `--tail`
		// mode a single stalled handshake must NOT end the session: close
		// follows and the normal bounded reconnect/backoff takes over.
		if (err?.message?.includes("handshake has timed out") && !state.tail) {
			finish(state, {
				exitCode: EXIT.GENERIC,
				reason:
					"Watcher connection timed out during the WebSocket handshake (server accepted the connection but never completed it).",
			});
			return;
		}
		// TLS/scheme failures (untrusted CA, expired cert, http vs TLS) also
		// surface on the WebSocket; classify them so the session ends with the
		// same stable code/hint as HTTP commands instead of a generic close.
		const task: Promise<void> = classifyTransportError(err, url)
			.then((classified) => {
				if (classified && !state.finished) {
					finish(state, {
						exitCode: EXIT.GENERIC,
						reason: classified.message,
						code: classified.code,
						hint: classified.hint,
					});
				}
			})
			.catch(() => undefined)
			.finally(() => {
				if (state.pendingClassification === task) {
					state.pendingClassification = undefined;
				}
			});
		state.pendingClassification = task;
		// Other errors (and tail-mode handshake timeouts) typically precede
		// `close`; let close drive reconnect unless classification finishes.
	});
}

export default async function logs(
	projectIdArg: string | undefined,
	deviceIdArg: string | undefined,
	options: LogsOptions,
): Promise<void> {
	const json = isJsonMode(options);

	// Validate CLI input before any network work: a NaN --lines would flow
	// into the watch URL as backfillLimit=NaN and an unknown --level would be
	// passed through to the server unvalidated.
	const lines =
		Number.isFinite(options.lines) && options.lines >= 1
			? Math.min(Math.floor(options.lines), 100)
			: DEFAULT_LINES;
	if (options.level && !VALID_LOG_LEVELS.has(options.level)) {
		const msg = `Invalid log level "${options.level}". Valid levels: ${[...VALID_LOG_LEVELS].join(", ")}`;
		if (json)
			emitJsonError(msg, {
				code: "invalid_log_level",
				hint: "Pick one of log, info, warn, error, debug (or omit --level).",
				docs: "https://docs.devicesdk.com/cli/logs/",
			});
		else {
			console.error(`✗ Error: ${msg}`);
			console.error(
				"  Pick one of log, info, warn, error, debug (or omit --level).",
			);
		}
		process.exit(EXIT.CONFIG_INVALID);
	}

	const token = await requireAuth();

	let projectId = projectIdArg;
	let deviceId = deviceIdArg;
	if (!projectId || !deviceId) {
		const config = await loadConfig(options.config);
		if (!projectId) projectId = config.projectId;
		if (!deviceId) {
			const deviceKeys = Object.keys(config.devices);
			if (deviceKeys.length === 1) {
				deviceId = deviceKeys[0];
			} else if (deviceKeys.length === 0) {
				if (json) {
					emitJsonError("No devices declared in devicesdk.ts", {
						code: "no_devices_configured",
						hint: "Add a device under `devices` in devicesdk.ts, or run `devicesdk init`.",
						docs: "https://docs.devicesdk.com/cli/logs/",
					});
				} else {
					console.error("✗ Error: No devices declared in devicesdk.ts\n");
				}
				process.exit(EXIT.CONFIG_INVALID);
			} else {
				if (json) {
					emitJsonError(
						"Multiple devices in devicesdk.ts - pass one as positional.",
						{
							code: "device_required",
							hint: `Pass a device id: devicesdk logs <device> (available: ${deviceKeys.join(", ")}).`,
							docs: "https://docs.devicesdk.com/cli/logs/",
						},
					);
				} else {
					console.error(
						"✗ Error: Multiple devices in devicesdk.ts - pass one as positional.\n",
					);
					console.error(`  Available: ${deviceKeys.join(", ")}`);
				}
				process.exit(EXIT.CONFIG_INVALID);
			}
		}
	}

	const result = await new Promise<SessionResult>((resolve) => {
		const state: SessionState = {
			tail: options.tail,
			level: options.level,
			// Server clamps to 100; mirror that here so users get predictable
			// behaviour without needing a server round-trip.
			lines,
			token,
			projectId,
			deviceId,
			json,
			seenIds: new Set(),
			bufferedHistory: [],
			historyComplete: false,
			reconnectAttempts: 0,
			reconnectDelay: RECONNECT_INITIAL_MS,
			finished: false,
			resolve,
		};

		process.once("SIGINT", () => {
			if (state.tail && json) {
				emitEvent("stopped", { exitCode: EXIT.SUCCESS });
			} else if (state.tail) {
				console.log("\nStopped tailing.");
			}
			finish(state, { exitCode: EXIT.SUCCESS });
		});

		openSession(state).catch((err) =>
			finish(state, {
				exitCode: EXIT.GENERIC,
				reason: String(err),
			}),
		);
	});

	if (result.reason) {
		const code = result.code ?? "logs_session_error";
		if (json && options.tail) {
			// Tail is a long-running event stream; a bare envelope after the
			// events would break "every line has an event" parsing.
			emitEvent("error", {
				error: {
					code,
					message: result.reason,
					...(result.hint ? { hint: result.hint } : {}),
					docs: "https://docs.devicesdk.com/cli/logs/",
				},
			});
		} else if (json) {
			emitJsonError(result.reason, {
				code,
				hint:
					result.hint ??
					"Check the device is deployed and the server is reachable.",
				docs: "https://docs.devicesdk.com/cli/logs/",
			});
		} else {
			console.error(`✗ ${result.reason}`);
			if (result.hint) console.error(`  ${result.hint}`);
		}
	}
	process.exit(result.exitCode);
}
