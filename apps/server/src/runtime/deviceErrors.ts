import type { DeviceContext } from "./deviceContext";
import type { DeviceFeed } from "./deviceFeed";
import {
	emitSuppressionSummary,
	persistScriptError,
	type ScriptErrorSink,
	type ScriptErrorWindow,
} from "./scriptErrors";

export interface LastError {
	message: string;
	kind: string;
	at: number;
}

/** Records the failures of the user's script and keeps the last one. */
export class DeviceErrors {
	/**
	 * Per-device rate-limit window for user-code errors (F3.6), mirroring the
	 * crash isolation policy: 10 persisted lines per second plus a summary.
	 */
	private errorWindow: ScriptErrorWindow = {
		windowStart: 0,
		count: 0,
		suppressed: 0,
	};

	/** Last recorded user-code error, mirrored on the device row. */
	private lastError: LastError | null = null;

	/** Last time a persisted error pushed a status event to watchers. */
	private lastErrorStatusAt = 0;

	/**
	 * Short timer that flushes the suppression summary even if the script
	 * stops throwing right after the rate limit kicked in (no next error would
	 * otherwise open a new window).
	 */
	private suppressionTimer: ReturnType<typeof setTimeout> | null = null;
	private suppressedKind = "script";

	constructor(
		private readonly context: DeviceContext,
		private readonly feed: DeviceFeed,
		/** Paths to leave out of the messages. */
		private readonly redactPrefixes: string[],
		private readonly onRecorded: (
			kind: string,
			error: unknown,
			message: string,
		) => void,
	) {}

	get last(): LastError | null {
		return this.lastError;
	}

	/** Restores the error stored on the device row. */
	restore(error: LastError): void {
		this.lastError = error;
	}

	/**
	 * Persists a user-code failure to device_logs and the device row, then
	 * pushes a status event so attached watchers see `lastError` without
	 * waiting for a reconnect. Rate limited in persistScriptError. Never
	 * throws: this runs inside the dispatch chain's catch, and a second failure
	 * there would become an unhandled rejection.
	 */
	record(label: string, error: unknown): void {
		if (this.context.isDisposed()) return;
		try {
			const code = (error as { code?: unknown } | null)?.code;
			const kind = code === "script_load_failed" ? "load" : label;
			const now = Date.now();
			const result = persistScriptError(this.errorSink(), kind, error, now);
			if (result.suppressed) {
				this.suppressedKind = kind;
				this.scheduleSuppressionSummary(now);
				return;
			}
			if (!result.persisted) return;
			this.context.alerts?.scriptError(
				this.context.deviceId,
				kind,
				result.message,
			);
			this.onRecorded(kind, error, result.message);
			if (result.lastErrorStored) {
				const changed =
					this.lastError === null ||
					this.lastError.kind !== kind ||
					this.lastError.message !== result.message;
				this.lastError = { message: result.message, kind, at: now };
				// Only push a status event when watchers would actually see a
				// different lastError; a script repeating the same failure must
				// not emit one status frame per error.
				if (changed && now - this.lastErrorStatusAt >= 1_000) {
					this.lastErrorStatusAt = now;
					this.feed.publishStatus();
				}
			}
		} catch (failure) {
			this.context.logger.warn("Failed to record user script error", {
				deviceId: this.context.deviceId,
				error: failure instanceof Error ? failure.message : "unknown",
			});
		}
	}

	private errorSink(): ScriptErrorSink {
		return {
			db: this.context.db,
			deviceId: this.context.deviceId,
			watchers: this.feed.watchers,
			logStream: this.feed.logStream,
			window: this.errorWindow,
			redactPrefixes: this.redactPrefixes,
		};
	}

	/**
	 * Schedules the "N suppressed" summary for when the current 1 s window
	 * ends. One timer per session; a second suppressed error reuses it.
	 */
	private scheduleSuppressionSummary(now: number): void {
		if (this.suppressionTimer) return;
		const delay = Math.max(0, this.errorWindow.windowStart + 1_000 - now) + 50;
		this.suppressionTimer = setTimeout(() => {
			this.suppressionTimer = null;
			if (this.context.isDisposed()) return;
			try {
				emitSuppressionSummary(this.errorSink(), this.suppressedKind);
			} catch {
				// Best-effort summary.
			}
		}, delay);
		this.suppressionTimer.unref?.();
	}

	/**
	 * Clears the stored last error after a successful capabilities handshake:
	 * the script that failed is now loaded and running, so the previous error
	 * is stale. Watchers see the cleared value in the status event.
	 */
	clear(): void {
		if (!this.lastError) return;
		this.lastError = null;
		try {
			this.context.db
				.query(
					`UPDATE devices
					 SET last_error_message = NULL, last_error_kind = NULL, last_error_at = NULL
					 WHERE id = ?1`,
				)
				.run(this.context.deviceId);
		} catch (error) {
			this.context.logger.warn("last_error clear failed (degraded)", {
				deviceId: this.context.deviceId,
				error: (error as Error).message,
			});
		}
		this.feed.publishStatus();
	}

	dispose(): void {
		if (this.suppressionTimer) clearTimeout(this.suppressionTimer);
		this.suppressionTimer = null;
	}
}
