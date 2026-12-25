import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { recordBackupFailure } from "../foundation/backupMetrics";
import type { ServerLogger } from "../foundation/logger";
import {
	type BackupCopy,
	backupCopies,
	COPY_TIMEOUT_MS,
	writePrivateFile,
} from "./copies";
import type { DailyBackupConfig } from "./dailyConfig";
import {
	BackupBusyError,
	type BackupMetadata,
	type BackupService,
	backupPath,
	createBackup,
	DAILY_ID_PREFIX,
	listBackups,
} from "./service";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const CHECK_INTERVAL_MS = 5 * MINUTE_MS;
/** Lets the server finish its start before the first check. */
const FIRST_CHECK_MS = 2 * MINUTE_MS;
const RETRY_AFTER_MS = HOUR_MS;
const ALERT_AGAIN_AFTER_MS = 24 * HOUR_MS;

interface CopyState {
	backup_id: string | null;
	/** When that backup arrived there. */
	at: string | null;
	error: string | null;
}

/** Kept in a file, so a restart neither repeats nor forgets anything. */
interface DailyState {
	last_attempt_ms: number;
	/** Why the last backup could not be created. */
	error: string | null;
	alerted_ms: number | null;
	copies: Record<string, CopyState>;
}

export interface DailyBackupStatus {
	enabled: boolean;
	hour: number;
	keep: number;
	running: boolean;
	/** False: the passphrase is only in DATA_DIR/.backup-passphrase. */
	own_passphrase: boolean;
	last_backup_id: string | null;
	last_success_at: string | null;
	next_at: string | null;
	error: string | null;
	copies: ({ target: BackupCopy["target"] } & CopyState)[];
}

export interface DailyBackupsDeps {
	service: BackupService;
	config: DailyBackupConfig;
	alerts: { backupFailed(message: string): void };
	logger: ServerLogger;
}

/** The last time that the clock showed `hour`:00, at or before `now`. */
export function lastSlot(now: number, hour: number): number {
	const slot = new Date(now);
	slot.setHours(hour, 0, 0, 0);
	if (slot.getTime() > now) slot.setDate(slot.getDate() - 1);
	return slot.getTime();
}

function nextSlot(now: number, hour: number): number {
	const slot = new Date(lastSlot(now, hour));
	slot.setDate(slot.getDate() + 1);
	return slot.getTime();
}

function describe(error: unknown): string {
	const { code, message } = (error ?? {}) as {
		code?: unknown;
		message?: unknown;
	};
	return [code, message]
		.filter((part) => typeof part === "string" && part !== "")
		.join(": ")
		.slice(0, 300);
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	return Promise.race([
		work,
		new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error("The copy took more than one hour")),
				COPY_TIMEOUT_MS,
			);
		}),
	]).finally(() => clearTimeout(timer));
}

/**
 * One encrypted backup a day, with optional copies outside DATA_DIR. A failure
 * is tried again every hour and alerts at most once a day.
 */
export class DailyBackups {
	private readonly deps: DailyBackupsDeps;
	private readonly copies: BackupCopy[];
	private timers: ReturnType<typeof setTimeout>[] = [];
	private current: Promise<void> | null = null;

	constructor(deps: DailyBackupsDeps) {
		this.deps = deps;
		this.copies = backupCopies(deps.config);
	}

	start(): void {
		if (!this.deps.config.enabled) return;
		const check = () => {
			void this.check().catch((error) =>
				this.deps.logger.error(error, "Daily backup check failed"),
			);
		};
		this.timers = [
			setTimeout(check, FIRST_CHECK_MS),
			setInterval(check, CHECK_INTERVAL_MS),
		];
		for (const timer of this.timers) timer.unref?.();
	}

	stop(): void {
		for (const timer of this.timers) clearTimeout(timer);
		this.timers = [];
	}

	/** Does what is missing: today's backup, or a copy that failed. */
	async check(now = Date.now()): Promise<void> {
		const state = await this.readState();
		const newest = await this.newest();
		const due =
			!newest || newest.created_at_ms < lastSlot(now, this.deps.config.hour);
		const missingCopy = this.copies.some(
			({ target }) => state.copies[target]?.backup_id !== newest?.id,
		);
		if (!due && !missingCopy) return;
		const failed =
			state.error !== null || Object.values(state.copies).some((c) => c.error);
		if (failed && now - state.last_attempt_ms < RETRY_AFTER_MS) return;
		await this.run({ now, create: due });
	}

	/** Runs at once. A second call waits for the one that is running. */
	run(options: { now?: number; create?: boolean } = {}): Promise<void> {
		this.current ??= this.execute(
			options.now ?? Date.now(),
			options.create ?? true,
		).finally(() => {
			this.current = null;
		});
		return this.current;
	}

	private async execute(now: number, create: boolean): Promise<void> {
		const { service, logger } = this.deps;
		const state = await this.readState();
		if (create) {
			try {
				const backup = await createBackup(service, {
					passphrase: await this.passphrase(),
					note: "daily backup",
					now,
					idPrefix: DAILY_ID_PREFIX,
				});
				state.error = null;
				logger.info("Daily backup created", {
					id: backup.id,
					size: backup.size,
				});
			} catch (error) {
				// Somebody is creating one by hand: the next check tries again.
				if (error instanceof BackupBusyError) return;
				state.error = describe(error);
			}
		}
		state.last_attempt_ms = now;
		const newest = await this.newest();
		if (newest) {
			for (const copy of this.copies) await this.sendCopy(copy, newest, state);
		}

		const problems = [
			...(state.error ? [`the backup failed: ${state.error}`] : []),
			...this.copies.flatMap(({ target }) => {
				const error = state.copies[target]?.error;
				return error ? [`the copy to ${target} failed: ${error}`] : [];
			}),
		];
		if (problems.length === 0) {
			state.alerted_ms = null;
		} else {
			const message = problems.join("; ");
			logger.error(null, `Daily backup: ${message}`);
			if (
				state.alerted_ms === null ||
				now - state.alerted_ms >= ALERT_AGAIN_AFTER_MS
			) {
				state.alerted_ms = now;
				this.deps.alerts.backupFailed(message);
			}
		}
		await writePrivateFile(this.statePath(), `${JSON.stringify(state)}\n`);
	}

	private async sendCopy(
		copy: BackupCopy,
		backup: BackupMetadata,
		state: DailyState,
	): Promise<void> {
		const previous = state.copies[copy.target];
		if (previous?.backup_id === backup.id) return;
		try {
			await withTimeout(
				copy.send(backupPath(this.deps.service, backup.id), backup.id),
			);
		} catch (error) {
			recordBackupFailure();
			state.copies[copy.target] = {
				backup_id: previous?.backup_id ?? null,
				at: previous?.at ?? null,
				error: describe(error) || "unknown error",
			};
			return;
		}
		state.copies[copy.target] = {
			backup_id: backup.id,
			at: new Date().toISOString(),
			error: null,
		};
		try {
			await withTimeout(copy.prune(this.deps.config.keep));
		} catch (error) {
			// The backup is safe; a key without delete permission is a choice.
			this.deps.logger.warn("Old backup copies could not be deleted", {
				target: copy.target,
				error: describe(error),
			});
		}
	}

	async status(now = Date.now()): Promise<DailyBackupStatus> {
		const { config } = this.deps;
		const state = await this.readState();
		const newest = await this.newest();
		return {
			enabled: config.enabled,
			hour: config.hour,
			keep: config.keep,
			running: this.current !== null,
			own_passphrase: config.passphrase !== null,
			last_backup_id: newest?.id ?? null,
			last_success_at: newest?.created_at ?? null,
			next_at: config.enabled
				? new Date(nextSlot(now, config.hour)).toISOString()
				: null,
			error: state.error,
			copies: this.copies.map(({ target }) => ({
				target,
				...(state.copies[target] ?? { backup_id: null, at: null, error: null }),
			})),
		};
	}

	private async newest(): Promise<BackupMetadata | null> {
		const items = await listBackups(this.deps.service);
		return (
			items.find((item) => item.id.startsWith(`${DAILY_ID_PREFIX}-`)) ?? null
		);
	}

	private async passphrase(): Promise<string> {
		if (this.deps.config.passphrase) return this.deps.config.passphrase;
		const path = join(this.deps.service.dataDir, ".backup-passphrase");
		try {
			const saved = (await readFile(path, "utf-8")).trim();
			if (saved) return saved;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		const created = randomBytes(24).toString("base64url");
		await writePrivateFile(path, `${created}\n`);
		return created;
	}

	private statePath(): string {
		return join(this.deps.service.backupsDir, "daily-state.json");
	}

	private async readState(): Promise<DailyState> {
		const empty = {
			last_attempt_ms: 0,
			error: null,
			alerted_ms: null,
			copies: {},
		};
		await mkdir(this.deps.service.backupsDir, { recursive: true, mode: 0o700 });
		try {
			const saved = JSON.parse(await readFile(this.statePath(), "utf-8"));
			return { ...empty, ...saved };
		} catch {
			return empty;
		}
	}
}
