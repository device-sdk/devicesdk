import type { DeviceCommand, DeviceResponse } from "@devicesdk/core";
import type { DeviceContext } from "./deviceContext";

/** Time to start and connect after waking up. */
const WAKE_GRACE_MS = 60_000;
/** The clock of a sleeping board is not exact. */
const CLOCK_ERROR = 0.05;

interface SleepOptions {
	/** The board is about to sleep: close its connection. */
	fallAsleep: (byScript: boolean) => void;
	/** Runs a command as the REST API does. */
	run: (command: Omit<DeviceCommand, "id">) => Promise<unknown>;
	log: (level: string, message: string) => void;
	publishStatus: () => void;
}

/** Follows the deep sleep of a board: asleep on purpose is not offline. */
export class DeviceSleep {
	/** The `deep_sleep` that waits for the answer of the board. */
	private requested: {
		id: string;
		seconds: number;
		byScript: boolean;
	} | null = null;
	/** Seconds of the last sleep that `keep_awake` did not let through. */
	private skipped: number | null = null;
	private sleep: { until: number; deadline: number } | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly context: DeviceContext,
		private readonly options: SleepOptions,
	) {}

	/** When the board should wake up. Null when it is awake, or is late. */
	get until(): number | null {
		return this.sleep?.until ?? null;
	}

	/** Later than this, the board counts as offline. */
	get deadline(): number | null {
		return this.sleep?.deadline ?? null;
	}

	restore(row: {
		sleeping_until?: number | null;
		sleep_deadline?: number | null;
	}): void {
		if (!row.sleeping_until || !row.sleep_deadline) return;
		this.follow({ until: row.sleeping_until, deadline: row.sleep_deadline });
	}

	/** A command went to the board. */
	sent(command: DeviceCommand, byScript: boolean): void {
		if (command.type !== "deep_sleep") return;
		const { seconds } = command.payload;
		this.requested = { id: command.id, seconds, byScript };
	}

	/**
	 * The script wants the board to sleep. False when it has to stay awake; the
	 * script then gets an answer as if the board slept.
	 */
	allows(command: DeviceCommand): boolean {
		if (command.type !== "deep_sleep" || !this.keepsAwake()) return true;
		this.skipped = command.payload.seconds;
		this.options.log(
			"info",
			`The script asked for ${command.payload.seconds} s of sleep, but "Keep awake" is on`,
		);
		return false;
	}

	/** The board answered a command. */
	answered(message: DeviceResponse): void {
		const requested = this.requested;
		if (!requested || message.id !== requested.id) return;
		this.requested = null;
		if (message.type === "command_error") return;
		const until = Date.now() + requested.seconds * 1000;
		this.save({
			until,
			deadline: until + requested.seconds * 1000 * CLOCK_ERROR + WAKE_GRACE_MS,
		});
		this.options.fallAsleep(requested.byScript);
	}

	/** The board connected. */
	woke(): void {
		this.requested = null;
		this.skipped = null;
		if (this.sleep) this.save(null);
	}

	/** `keep_awake` was turned off: the board can have the sleep it missed. */
	resume(): void {
		const seconds = this.skipped;
		this.skipped = null;
		if (seconds === null) return;
		void this.options.run({ type: "deep_sleep", payload: { seconds } });
	}

	stop(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private keepsAwake(): boolean {
		const row = this.context.db
			.query("SELECT keep_awake FROM devices WHERE id = ?1")
			.get(this.context.deviceId) as { keep_awake: number } | null;
		return row?.keep_awake === 1;
	}

	private save(sleep: DeviceSleep["sleep"]): void {
		try {
			this.context.db
				.query(
					"UPDATE devices SET sleeping_until = ?1, sleep_deadline = ?2 WHERE id = ?3",
				)
				.run(
					sleep?.until ?? null,
					sleep?.deadline ?? null,
					this.context.deviceId,
				);
		} catch (error) {
			this.context.logger.warn("sleep write failed (degraded)", {
				deviceId: this.context.deviceId,
				error: (error as Error).message,
			});
		}
		this.follow(sleep);
	}

	private follow(sleep: DeviceSleep["sleep"]): void {
		this.stop();
		this.sleep = sleep;
		if (!sleep) return;
		this.timer = setTimeout(
			() => {
				this.save(null);
				this.options.publishStatus();
			},
			Math.max(0, sleep.deadline - Date.now()),
		);
		this.timer.unref?.();
	}
}
