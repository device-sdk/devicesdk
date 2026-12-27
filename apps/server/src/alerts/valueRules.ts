import type { Database } from "bun:sqlite";
import type { AlertCondition, AlertDeclaration } from "@devicesdk/core";

export type AlertValue = AlertDeclaration["value"];

export interface AlertRule {
	id: string;
	name: string | null;
	entity_id: string;
	condition: AlertCondition;
	value: AlertValue;
	for_seconds: number;
	/** The alert was sent and the value is not back to normal. */
	firing: boolean;
	fired_at: number | null;
	/** `code`: it came with the script version. */
	source: "code" | "manual";
	created_at: number;
}

export interface ValueChange {
	rule: AlertRule;
	firing: boolean;
	/** The last value seen, or null after a restart of the server. */
	value: unknown;
}

interface RuleRow {
	id: string;
	device_id: string;
	name: string | null;
	entity_id: string;
	condition: AlertCondition;
	value: string;
	for_ms: number;
	firing: number;
	fired_at: number | null;
	changing_since: number | null;
	created_at: number;
	/** See migration 0053. */
	origin: "manual" | "code" | "adopted";
}

interface LiveRule extends RuleRow {
	expected: AlertValue;
	last: unknown;
	timer: ReturnType<typeof setTimeout> | null;
}

/** How long to wait for a device that is offline when the time is over. */
const OFFLINE_RECHECK_MS = 30_000;

/** Null when the value cannot be compared: then nothing changes. */
export function matches(
	condition: AlertCondition,
	expected: AlertValue,
	value: unknown,
): boolean | null {
	if (value === null || value === undefined || typeof value === "object") {
		return null;
	}
	if (condition === "equals") return String(value) === String(expected);
	if (condition === "not_equals") return String(value) !== String(expected);
	if (typeof value !== "number" || typeof expected !== "number") return null;
	return condition === "above" ? value > expected : value < expected;
}

export function describeRule(rule: AlertRule): string {
	const condition = rule.condition
		.replace("_", " ")
		.replace("equals", "equal to");
	const { for_seconds: seconds } = rule;
	const time =
		seconds === 0
			? ""
			: seconds % 3600 === 0
				? ` for ${seconds / 3600} h`
				: seconds % 60 === 0
					? ` for ${seconds / 60} min`
					: ` for ${seconds} s`;
	return `${condition} ${rule.value}${time}`;
}

function publicRule(row: RuleRow): AlertRule {
	return {
		id: row.id,
		name: row.name,
		entity_id: row.entity_id,
		condition: row.condition,
		value: JSON.parse(row.value) as AlertValue,
		for_seconds: row.for_ms / 1000,
		firing: row.firing === 1,
		fired_at: row.fired_at,
		source: row.origin === "manual" ? "manual" : "code",
		created_at: row.created_at,
	};
}

function isSameAlert(row: RuleRow, alert: AlertDeclaration): boolean {
	return (
		row.entity_id === alert.entity_id &&
		row.condition === alert.condition &&
		row.value === JSON.stringify(alert.value) &&
		row.for_ms === (alert.for_seconds ?? 0) * 1000
	);
}

/**
 * Compares every value of a device with its rules. A rule fires when its
 * condition held for the whole time, and ends when it did not hold for the same
 * time, so a value that swings around the limit sends one alert. The state is in
 * SQLite: a restart of the server neither loses nor repeats an alert.
 */
export class ValueRules {
	/** The rules of the devices that sent a value, loaded once per device. */
	private readonly devices = new Map<string, LiveRule[]>();
	private stopped = false;

	constructor(
		private readonly db: Database,
		private readonly onChange: (deviceId: string, change: ValueChange) => void,
	) {}

	/** Continues the waits that a restart of the server interrupted. */
	start(): void {
		const rows = this.db
			.query(
				"SELECT DISTINCT device_id FROM device_alert_rules WHERE changing_since IS NOT NULL",
			)
			.all() as { device_id: string }[];
		for (const { device_id } of rows) this.load(device_id);
	}

	stop(): void {
		this.stopped = true;
		for (const deviceId of [...this.devices.keys()]) this.unload(deviceId);
	}

	observe(deviceId: string, entityId: string, value: unknown): void {
		if (this.stopped) return;
		for (const rule of this.load(deviceId)) {
			if (rule.entity_id === entityId) this.compare(rule, value);
		}
	}

	list(deviceId: string): AlertRule[] {
		return (
			this.db
				.query(
					"SELECT * FROM device_alert_rules WHERE device_id = ?1 ORDER BY created_at, id",
				)
				.all(deviceId) as RuleRow[]
		).map(publicRule);
	}

	create(deviceId: string, alert: AlertDeclaration): AlertRule {
		const row = this.insert(deviceId, alert, "manual", Date.now());
		this.unload(deviceId);
		this.compareLatest(deviceId, [row.id]);
		const rule = this.load(deviceId).find(({ id }) => id === row.id);
		return publicRule(rule ?? row);
	}

	/** The JSON list of a version. An upload without alerts keeps it. */
	versionAlerts(versionId: string | null | undefined): string {
		const row = this.db
			.query("SELECT alerts FROM device_scripts WHERE version_id = ?1")
			.get(versionId ?? null) as { alerts: string } | null;
		return row?.alerts ?? "[]";
	}

	/**
	 * Makes the alerts from code those of a script version. Manual alerts stay,
	 * and an alert that did not change keeps its state, so a deploy does not send
	 * it again.
	 */
	applyVersion(
		deviceId: string,
		versionId: string,
		{ rollback = false } = {},
	): void {
		const version = this.db
			.query(
				"SELECT alerts FROM device_scripts WHERE device_id = ?1 AND version_id = ?2",
			)
			.get(deviceId, versionId) as { alerts: string } | null;
		if (!version) return;
		const wanted = JSON.parse(version.alerts) as AlertDeclaration[];
		const added: string[] = [];
		this.db.transaction(() => {
			const rows = this.db
				.query("SELECT * FROM device_alert_rules WHERE device_id = ?1")
				.all(deviceId) as RuleRow[];
			// Those from code first: a manual copy of one is not touched.
			rows.sort(
				(a, b) => Number(a.origin === "manual") - Number(b.origin === "manual"),
			);
			const now = Date.now();
			for (const [index, alert] of wanted.entries()) {
				const found = rows.findIndex((row) => isSameAlert(row, alert));
				if (found === -1) {
					added.push(this.insert(deviceId, alert, "code", now + index).id);
					continue;
				}
				const [row] = rows.splice(found, 1);
				this.db
					.query(
						"UPDATE device_alert_rules SET name = ?1, origin = ?2 WHERE id = ?3",
					)
					.run(
						alert.name ?? null,
						row.origin === "manual" ? "adopted" : row.origin,
						row.id,
					);
			}
			for (const { id, origin } of rows) {
				if (origin === "manual") continue;
				this.db
					.query(
						origin === "adopted" && rollback
							? "UPDATE device_alert_rules SET origin = 'manual' WHERE id = ?1"
							: "DELETE FROM device_alert_rules WHERE id = ?1",
					)
					.run(id);
			}
		})();
		this.unload(deviceId);
		this.load(deviceId);
		this.compareLatest(deviceId, added);
	}

	private insert(
		deviceId: string,
		alert: AlertDeclaration,
		origin: RuleRow["origin"],
		createdAt: number,
	): RuleRow {
		return this.db
			.query(
				`INSERT INTO device_alert_rules
				 (id, device_id, name, entity_id, condition, value, for_ms, created_at, origin)
				 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING *`,
			)
			.get(
				crypto.randomUUID(),
				deviceId,
				alert.name ?? null,
				alert.entity_id,
				alert.condition,
				JSON.stringify(alert.value),
				(alert.for_seconds ?? 0) * 1000,
				createdAt,
				origin,
			) as RuleRow;
	}

	/** The value may already be over the limit of a new rule and not change again. */
	private compareLatest(deviceId: string, ids: string[]): void {
		for (const rule of this.load(deviceId)) {
			if (!ids.includes(rule.id)) continue;
			const latest = this.db
				.query(
					"SELECT value FROM device_entity_state_latest WHERE device_id = ?1 AND entity_id = ?2",
				)
				.get(deviceId, rule.entity_id) as { value: string } | null;
			if (latest) this.compare(rule, JSON.parse(latest.value));
		}
	}

	delete(deviceId: string, id: string): boolean {
		const { changes } = this.db
			.query("DELETE FROM device_alert_rules WHERE id = ?1 AND device_id = ?2")
			.run(id, deviceId);
		if (changes > 0) this.unload(deviceId);
		return changes > 0;
	}

	private load(deviceId: string): LiveRule[] {
		const known = this.devices.get(deviceId);
		if (known) return known;
		const rows = this.db
			.query("SELECT * FROM device_alert_rules WHERE device_id = ?1")
			.all(deviceId) as RuleRow[];
		const rules = rows.map(
			(row): LiveRule => ({
				...row,
				expected: JSON.parse(row.value) as AlertValue,
				last: null,
				timer: null,
			}),
		);
		this.devices.set(deviceId, rules);
		for (const rule of rules) {
			if (rule.changing_since !== null) {
				this.wait(rule, rule.changing_since + rule.for_ms - Date.now());
			}
		}
		return rules;
	}

	private unload(deviceId: string): void {
		for (const { timer } of this.devices.get(deviceId) ?? []) {
			if (timer) clearTimeout(timer);
		}
		this.devices.delete(deviceId);
	}

	private compare(rule: LiveRule, value: unknown): void {
		const holds = matches(rule.condition, rule.expected, value);
		if (holds === null) return;
		rule.last = value;
		if (holds === (rule.firing === 1)) {
			if (rule.changing_since === null) return;
			if (rule.timer) clearTimeout(rule.timer);
			rule.timer = null;
			this.saveChanging(rule, null);
		} else if (rule.for_ms === 0) {
			this.flip(rule);
		} else if (rule.changing_since === null) {
			this.saveChanging(rule, Date.now());
			this.wait(rule, rule.for_ms);
		}
	}

	private saveChanging(rule: LiveRule, since: number | null): void {
		rule.changing_since = since;
		this.db
			.query("UPDATE device_alert_rules SET changing_since = ?1 WHERE id = ?2")
			.run(since, rule.id);
	}

	private wait(rule: LiveRule, ms: number): void {
		rule.timer = setTimeout(
			() => {
				rule.timer = null;
				const device = this.db
					.query("SELECT connected FROM devices WHERE id = ?1")
					.get(rule.device_id) as { connected: number } | null;
				if (!device) return;
				// Nobody knows the value of a device that is offline, and that has
				// an alert of its own.
				if (device.connected) this.flip(rule);
				else this.wait(rule, OFFLINE_RECHECK_MS);
			},
			Math.max(ms, 0),
		);
		rule.timer.unref?.();
	}

	private flip(rule: LiveRule): void {
		const firing = rule.firing === 0;
		rule.firing = firing ? 1 : 0;
		rule.fired_at = firing ? Date.now() : null;
		rule.changing_since = null;
		const { changes } = this.db
			.query(
				"UPDATE device_alert_rules SET firing = ?1, fired_at = ?2, changing_since = NULL WHERE id = ?3",
			)
			.run(rule.firing, rule.fired_at, rule.id);
		if (changes === 0) return;
		this.onChange(rule.device_id, {
			rule: publicRule(rule),
			firing,
			value: rule.last,
		});
	}
}
