import { CRON_STORAGE_KEY, MAX_TIMER_DELAY_MS } from "@devicesdk/core/engine";
import type { DeviceContext } from "./deviceContext";
import { cronRearmTarget } from "./engineAdapters";
import type { ScriptRunner } from "./scriptRunner";

/** Wakes the script when the next cron of a connected device is due. */
export class CronTimer {
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly context: DeviceContext,
		private readonly connection: {
			/** A device socket is open. */
			isOpen(): boolean;
			/** That socket completed the firmware handshake. */
			isReady(): boolean;
			engine(): ScriptRunner | null;
		},
	) {}

	private isConnected(): boolean {
		return !this.context.isDisposed() && this.connection.isOpen();
	}

	/** Reads the persisted schedule and arms a timer without loading a script. */
	armFromStorage(): void {
		const next = this.nextStoredFireAt();
		if (next !== null) this.arm(next);
	}

	private nextStoredFireAt(): number | null {
		const row = this.context.db
			.query("SELECT value FROM device_kv WHERE device_id = ?1 AND key = ?2")
			.get(this.context.deviceId, CRON_STORAGE_KEY) as {
			value: string | null;
		} | null;
		if (!row?.value) return null;
		try {
			const schedules = JSON.parse(row.value) as Record<
				string,
				{ nextFireAt: number }
			>;
			let next: number | null = null;
			for (const entry of Object.values(schedules)) {
				if (!Number.isFinite(entry.nextFireAt)) continue;
				if (next === null || entry.nextFireAt < next) next = entry.nextFireAt;
			}
			return next;
		} catch {
			return null;
		}
	}

	arm(target: number | null): void {
		this.clear();
		if (target === null || !this.isConnected()) return;
		const delay = Math.min(
			Math.max(target - Date.now(), 0),
			MAX_TIMER_DELAY_MS,
		);
		this.timer = setTimeout(() => {
			this.timer = null;
			if (Date.now() < target) {
				// Long-delay hop (target beyond the 32-bit timer ceiling).
				this.arm(target);
				return;
			}
			void this.fire();
		}, delay);
	}

	clear(): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private async fire(): Promise<void> {
		if (!this.isConnected()) return;
		// A replacement socket may still be handshaking while the engine is
		// marked connected from the previous one. Do not spin on a past fire
		// time: wait at least a second for the handshake.
		if (!this.connection.isReady()) {
			this.arm(cronRearmTarget(this.nextStoredFireAt(), Date.now()));
			return;
		}
		const engine = this.connection.engine();
		if (!engine?.isConnected) {
			this.arm(Date.now() + 1_000);
			return;
		}
		try {
			await engine.fireDueCrons(Date.now());
			let next = await engine.nextCronFireAt();
			if (next !== null && next <= Date.now()) {
				// Connection gate returned without advancing the schedule.
				next = Date.now() + 1_000;
			}
			if (this.isConnected() && this.connection.isReady()) {
				this.arm(next);
			}
		} catch (error) {
			// The script was stopped or replaced; the next connect arms again.
			if (this.connection.engine() !== engine) return;
			this.context.logger.error(error, "Error in user worker onCron", {
				deviceId: this.context.deviceId,
			});
			// Reschedule instead of leaving the schedule unarmed.
			if (this.isConnected()) {
				this.arm(Date.now() + 60_000);
			}
		}
	}
}
