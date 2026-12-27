import type { Database } from "bun:sqlite";
import type { ServerLogger } from "../foundation/logger";
import { runOutsideScriptContext } from "../runtime/consoleCapture";
import type { ScriptRollback } from "../runtime/scriptTrial";
import { type AlertsConfig, alertsEnabled } from "./config";
import {
	type AlertPayload,
	type DeliveryResult,
	deliverOnce,
	isRetryable,
} from "./delivery";
import { describeRule, type ValueChange, ValueRules } from "./valueRules";

/** What the device runtime reports; implemented by AlertService. */
export interface AlertSink {
	deviceOnline(deviceId: string): void;
	/** `since` is in the future for a board that sleeps until about then. */
	deviceOffline(deviceId: string, since?: number): void;
	scriptError(deviceId: string, kind: string, message: string): void;
	scriptRolledBack(deviceId: string, rollback: ScriptRollback): void;
	/** A new value of an entity: `emitState` or a reading of the board. */
	entityValue(deviceId: string, entityId: string, value: unknown): void;
}

interface AlertDeviceRow {
	device_slug: string;
	device_name: string | null;
	project_slug: string;
	project_name: string | null;
	connected: number;
	alerts_muted: number;
	offline_since: number | null;
	offline_alerted_at: number | null;
}

const DEFAULT_RETRY_DELAYS_MS = [5_000, 30_000, 120_000];
/** Alerts waiting for a retry; beyond this new failures are dropped (logged). */
const MAX_PENDING_RETRIES = 100;

export interface AlertServiceDeps {
	db: Database;
	config: AlertsConfig;
	logger: ServerLogger;
	/** Overridable for tests. */
	retryDelaysMs?: readonly number[];
}

/**
 * Turns device runtime events into outbound alerts.
 *
 * - An outage alerts once, after the device stayed offline for
 *   `offlineDelayMs` (a deploy reboot or a Wi-Fi blip stays silent), and only
 *   an outage that alerted produces a "back online" alert.
 * - The outage lives in SQLite, so restarting the server neither loses it nor
 *   repeats the alert.
 * - Script errors alert at most once per device per `errorCooldownMs`.
 *
 * Every method is safe to call from the dispatch path: nothing throws and
 * nothing is awaited.
 */
export class AlertService implements AlertSink {
	readonly config: AlertsConfig;
	/** Alerts by value. They follow the values even without a target. */
	readonly rules: ValueRules;
	private readonly deps: AlertServiceDeps;
	private readonly retryDelaysMs: readonly number[];
	private readonly offlineTimers = new Map<
		string,
		ReturnType<typeof setTimeout>
	>();
	private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
	private readonly lastErrorAlertAt = new Map<string, number>();
	private stopped = false;

	constructor(deps: AlertServiceDeps) {
		this.deps = deps;
		this.config = deps.config;
		this.retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
		this.rules = new ValueRules(deps.db, (deviceId, change) =>
			this.guard("valueRule", () => this.valueChanged(deviceId, change)),
		);
	}

	get enabled(): boolean {
		return alertsEnabled(this.config);
	}

	/**
	 * Resumes outages after a restart. Must run before the hub resets
	 * `devices.connected`: devices that were online get the full delay to
	 * reconnect before they count as offline.
	 */
	start(now = Date.now()): void {
		this.guard("rules", () => this.rules.start());
		if (!this.enabled) return;
		this.guard("start", () => {
			this.deps.db
				.query(
					"UPDATE devices SET offline_since = ?1 WHERE connected = 1 AND offline_alerted_at IS NULL",
				)
				.run(now);
			const rows = this.deps.db
				.query(
					"SELECT id, offline_since FROM devices WHERE offline_since IS NOT NULL AND offline_alerted_at IS NULL",
				)
				.all() as { id: string; offline_since: number }[];
			for (const row of rows) this.armOfflineTimer(row.id, row.offline_since);
		});
	}

	stop(): void {
		this.stopped = true;
		this.rules.stop();
		for (const timer of this.offlineTimers.values()) clearTimeout(timer);
		this.offlineTimers.clear();
		for (const timer of this.retryTimers) clearTimeout(timer);
		this.retryTimers.clear();
	}

	deviceOffline(deviceId: string, since = Date.now()): void {
		if (!this.enabled || this.stopped) return;
		this.guard("deviceOffline", () => {
			// COALESCE: a rejected handshake during an outage must not restart it.
			this.deps.db
				.query(
					"UPDATE devices SET offline_since = COALESCE(offline_since, ?1) WHERE id = ?2",
				)
				.run(since, deviceId);
			this.armOfflineTimer(deviceId, since);
		});
	}

	deviceOnline(deviceId: string): void {
		if (!this.enabled || this.stopped) return;
		this.guard("deviceOnline", () => {
			const timer = this.offlineTimers.get(deviceId);
			if (timer) {
				clearTimeout(timer);
				this.offlineTimers.delete(deviceId);
			}
			const row = this.loadDevice(deviceId);
			if (!row || row.offline_since === null) return;
			this.deps.db
				.query(
					"UPDATE devices SET offline_since = NULL, offline_alerted_at = NULL WHERE id = ?1",
				)
				.run(deviceId);
			if (row.offline_alerted_at === null || row.alerts_muted) return;
			const now = Date.now();
			const seconds = Math.round((now - row.offline_since) / 1000);
			this.send(
				this.payload("device.online", row, now, "is back online", {
					offline_since: new Date(row.offline_since).toISOString(),
					offline_seconds: seconds,
				}),
			);
		});
	}

	scriptError(deviceId: string, kind: string, message: string): void {
		if (!this.enabled || this.stopped) return;
		this.guard("scriptError", () => {
			const now = Date.now();
			const last = this.lastErrorAlertAt.get(deviceId);
			if (last !== undefined && now - last < this.config.errorCooldownMs) {
				return;
			}
			const row = this.loadDevice(deviceId);
			if (!row || row.alerts_muted) return;
			this.lastErrorAlertAt.set(deviceId, now);
			const summary = message.split("\n", 1)[0];
			this.send(
				this.payload("device.script_error", row, now, `failed: ${summary}`, {
					kind,
					error: message,
				}),
			);
		});
	}

	scriptRolledBack(deviceId: string, rollback: ScriptRollback): void {
		this.guard("rules", () =>
			this.rules.applyVersion(deviceId, rollback.to_version_id, {
				rollback: true,
			}),
		);
		if (!this.enabled || this.stopped) return;
		this.guard("scriptRolledBack", () => {
			const row = this.loadDevice(deviceId);
			if (!row || row.alerts_muted) return;
			this.send(
				this.payload(
					"device.script_rolled_back",
					row,
					rollback.at,
					`went back to the previous version: ${rollback.reason}`,
					{ ...rollback, at: undefined },
				),
			);
		});
	}

	entityValue(deviceId: string, entityId: string, value: unknown): void {
		this.guard("entityValue", () =>
			this.rules.observe(deviceId, entityId, value),
		);
	}

	private valueChanged(deviceId: string, change: ValueChange): void {
		if (!this.enabled || this.stopped) return;
		const row = this.loadDevice(deviceId);
		if (!row || row.alerts_muted) return;
		const { rule, firing, value } = change;
		const name = rule.name ?? rule.entity_id;
		const now = value === null ? "" : ` is ${value}`;
		this.send(
			this.payload(
				firing ? "device.value_alert" : "device.value_normal",
				row,
				Date.now(),
				firing
					? `${name}${now} (${describeRule(rule)})`
					: `${name}${now}, back to normal (was ${describeRule(rule)})`,
				{
					rule_id: rule.id,
					name: rule.name,
					entity_id: rule.entity_id,
					condition: rule.condition,
					limit: rule.value,
					for_seconds: rule.for_seconds,
					value,
				},
			),
		);
	}

	backupFailed(error: string): void {
		if (!this.enabled || this.stopped) return;
		this.send({
			event: "server.backup_failed",
			message: `Daily backup: ${error}`,
			at: new Date().toISOString(),
			project: null,
			device: null,
			details: { error },
		});
	}

	/** Sends a test alert to every target and reports each outcome. */
	sendTest(): Promise<DeliveryResult[]> {
		return deliverOnce(this.config, {
			event: "test",
			message: "Alerts from this DeviceSDK server are working.",
			at: new Date().toISOString(),
			project: null,
			device: null,
			details: {},
		});
	}

	private armOfflineTimer(deviceId: string, since = 0): void {
		if (this.offlineTimers.has(deviceId)) return;
		// Outside the script context: this can run from a user handler's stack,
		// and a script's crash-isolation scope must not own server timers.
		const timer = runOutsideScriptContext(() =>
			setTimeout(
				() => {
					this.offlineTimers.delete(deviceId);
					this.guard("offlineTimer", () => this.raiseOffline(deviceId));
				},
				Math.max(0, since - Date.now()) + this.config.offlineDelayMs,
			),
		);
		timer.unref?.();
		this.offlineTimers.set(deviceId, timer);
	}

	private raiseOffline(deviceId: string): void {
		const row = this.loadDevice(deviceId);
		if (!row || row.offline_since === null || row.offline_alerted_at !== null) {
			return;
		}
		// A socket that is open but has not completed the handshake yet: check
		// again later instead of dropping the outage.
		if (row.connected) {
			this.armOfflineTimer(deviceId);
			return;
		}
		const now = Date.now();
		// Recorded even when muted, so unmuting mid-outage stays silent.
		this.deps.db
			.query("UPDATE devices SET offline_alerted_at = ?1 WHERE id = ?2")
			.run(now, deviceId);
		if (row.alerts_muted) return;
		const since = new Date(row.offline_since).toISOString();
		this.send(
			this.payload("device.offline", row, now, `is offline since ${since}`, {
				offline_since: since,
			}),
		);
	}

	private loadDevice(deviceId: string): AlertDeviceRow | null {
		return this.deps.db
			.query(
				`SELECT d.device_slug, d.name AS device_name, d.connected,
				        d.alerts_muted, d.offline_since, d.offline_alerted_at,
				        p.project_slug, p.name AS project_name
				 FROM devices d JOIN projects p ON p.id = d.project_id
				 WHERE d.id = ?1`,
			)
			.get(deviceId) as AlertDeviceRow | null;
	}

	private payload(
		event: AlertPayload["event"],
		row: AlertDeviceRow,
		now: number,
		text: string,
		details: Record<string, unknown>,
	): AlertPayload {
		const label = row.device_name || row.device_slug;
		return {
			event,
			message: `${label} (${row.project_slug}/${row.device_slug}) ${text}`,
			at: new Date(now).toISOString(),
			project: { slug: row.project_slug, name: row.project_name },
			device: { slug: row.device_slug, name: row.device_name },
			details,
		};
	}

	private send(payload: AlertPayload): void {
		runOutsideScriptContext(() => {
			void this.attempt(payload, 0);
		});
	}

	private async attempt(
		payload: AlertPayload,
		attempt: number,
		only?: DeliveryResult["target"],
	): Promise<void> {
		const results = await deliverOnce(this.config, payload, only);
		for (const result of results) {
			if (result.ok || this.stopped) continue;
			const delay = this.retryDelaysMs[attempt];
			const retry =
				isRetryable(result) &&
				delay !== undefined &&
				this.retryTimers.size < MAX_PENDING_RETRIES;
			this.deps.logger.warn(
				retry ? "Alert delivery failed; will retry" : "Alert delivery failed",
				{ target: result.target, event: payload.event, error: result.error },
			);
			if (!retry) continue;
			const timer = setTimeout(() => {
				this.retryTimers.delete(timer);
				void this.attempt(payload, attempt + 1, result.target);
			}, delay);
			timer.unref?.();
			this.retryTimers.add(timer);
		}
	}

	private guard(operation: string, fn: () => void): void {
		try {
			fn();
		} catch (error) {
			this.deps.logger.warn("Alert processing failed", {
				operation,
				error: (error as Error).message,
			});
		}
	}
}
