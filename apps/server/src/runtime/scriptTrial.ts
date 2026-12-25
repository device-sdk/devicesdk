import type { FsBlobStore } from "../storage/fsBlobStore";
import type { DeviceContext } from "./deviceContext";
import type { DeviceMeta } from "./types";

/** A new version is on trial until it ran for this long on the device. */
export const SCRIPT_TRIAL_MS = 60_000;
/** Failures of a handler that does not run at the start can be occasional. */
const MAX_HANDLER_ERRORS = 3;

export interface ScriptRollback {
	from_version_id: string;
	to_version_id: string;
	reason: string;
	at: number;
}

interface TrialOptions {
	scripts: FsBlobStore;
	trialMs?: number;
	isConnected: () => boolean;
	reboot: () => Promise<unknown>;
	/** Tells the user, in the device log and to the watchers. */
	notify: (rollback: ScriptRollback) => void;
}

/**
 * Goes back to the last version that worked when a new one fails right after
 * its deploy: it does not load, its onDeviceConnect throws, it blocks its
 * thread, or its other handlers throw three times in the first minute.
 */
export class ScriptTrial {
	private meta: DeviceMeta | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private handlerErrors = 0;
	private failed = false;
	/** Versions that need no more checks in this process. */
	private passedVersion: string | null = null;
	private rollingBack = false;
	private lastRollback: ScriptRollback | null = null;

	constructor(
		private readonly context: DeviceContext,
		private readonly options: TrialOptions,
	) {}

	/** The last rollback, until the next deploy. */
	get last(): ScriptRollback | null {
		return this.lastRollback;
	}

	/** Restores the rollback stored on the device row. */
	restore(rollback: ScriptRollback): void {
		this.lastRollback = rollback;
	}

	/** The device connected and starts to run this version. */
	begin(meta: DeviceMeta): void {
		this.stop();
		this.meta = meta;
		this.handlerErrors = 0;
		this.failed = false;
		if (this.passedVersion === meta.versionId) return;
		this.timer = setTimeout(
			() => this.pass(meta.versionId),
			this.options.trialMs ?? SCRIPT_TRIAL_MS,
		);
		this.timer.unref?.();
	}

	/** The device disconnected: the minute starts again when it is back. */
	stop(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	/** The script did its work and put the board to sleep: the minute is over. */
	finish(): void {
		if (!this.timer || !this.meta) return;
		this.stop();
		this.pass(this.meta.versionId);
	}

	/** The user deployed a version: the previous rollback is history. */
	deployed(): void {
		this.lastRollback = null;
		this.context.db
			.query(
				"UPDATE devices SET rollback_from = NULL, rollback_reason = NULL, rollback_at = NULL WHERE id = ?1",
			)
			.run(this.context.deviceId);
	}

	onError(kind: string, error: unknown, message: string): void {
		const meta = this.meta;
		if (!meta || this.passedVersion === meta.versionId) return;
		if (!this.isSerious(kind, error)) return;
		this.failed = true;
		void this.rollback(meta, message).catch((failure) =>
			this.context.logger.error(failure, "Automatic rollback failed", {
				deviceId: this.context.deviceId,
			}),
		);
	}

	private isSerious(kind: string, error: unknown): boolean {
		if (kind === "crash") return true;
		if (kind === "load") {
			const { code } = (error ?? {}) as { code?: unknown };
			return code === "script_load_failed";
		}
		// A command that was waiting fails when the device disconnects, and a
		// remote call fails when its caller sends something wrong.
		if (!this.options.isConnected() || kind === "rpc") return false;
		if (kind === "onDeviceConnect") return true;
		this.handlerErrors++;
		return this.handlerErrors >= MAX_HANDLER_ERRORS;
	}

	private pass(versionId: string): void {
		this.timer = null;
		if (this.failed || this.context.isDisposed()) return;
		this.context.db
			.query(
				"UPDATE device_scripts SET verified_at = ?1 WHERE device_id = ?2 AND version_id = ?3",
			)
			.run(Date.now(), this.context.deviceId, versionId);
		this.passedVersion = versionId;
	}

	private async rollback(meta: DeviceMeta, message: string): Promise<void> {
		if (this.rollingBack || this.context.isDisposed()) return;
		const { db, deviceId } = this.context;
		const previous = db
			.query(
				`SELECT good.version_id FROM devices d
				 JOIN device_scripts bad ON bad.device_id = d.id
				      AND bad.version_id = d.current_version_id
				 JOIN device_scripts good ON good.device_id = d.id
				      AND good.version_id != bad.version_id
				 WHERE d.id = ?1 AND d.auto_rollback = 1 AND d.current_version_id = ?2
				       AND bad.verified_at IS NULL AND good.verified_at IS NOT NULL
				 ORDER BY good.verified_at DESC LIMIT 1`,
			)
			.get(deviceId, meta.versionId) as { version_id: string } | null;
		if (!previous) return;

		this.rollingBack = true;
		try {
			const folder = `${meta.userId}/${meta.projectSlug}/${meta.deviceSlug}`;
			const script = await this.options.scripts.get(
				`${folder}/${previous.version_id}.js`,
			);
			if (!script) return;
			const source = await script.text();
			const rollback: ScriptRollback = {
				from_version_id: meta.versionId,
				to_version_id: previous.version_id,
				reason: message.split("\n", 1)[0].slice(0, 500),
				at: Date.now(),
			};
			// Nothing to do when the user deployed another version meanwhile.
			const { changes } = db
				.query(
					`UPDATE devices SET current_version_id = ?1, updated_at = ?2,
					        rollback_from = ?3, rollback_reason = ?4, rollback_at = ?2
					 WHERE id = ?5 AND current_version_id = ?3`,
				)
				.run(
					rollback.to_version_id,
					rollback.at,
					rollback.from_version_id,
					rollback.reason,
					deviceId,
				);
			if (changes === 0) return;
			this.lastRollback = rollback;
			await this.options.scripts.put(`${folder}/latest.js`, source);
			this.options.notify(rollback);
			this.context.alerts?.scriptRolledBack(deviceId, rollback);
			// The board starts clean and connects with the previous version.
			if (this.options.isConnected()) await this.options.reboot();
		} finally {
			this.rollingBack = false;
		}
	}
}
