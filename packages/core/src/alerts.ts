// ---- Alerts by value ----
// Declared per device in `devicesdk.ts` under `alerts`; every deploy sends
// them with the script. The API and MCP use the same fields.

export const ALERT_CONDITIONS = [
	"above",
	"below",
	"equals",
	"not_equals",
] as const;

export type AlertCondition = (typeof ALERT_CONDITIONS)[number];

export interface AlertDeclaration {
	/** Shown in the alert instead of `entity_id`. */
	name?: string;
	/**
	 * The name in `DEVICE.emitState`. For readings of the board: `temperature`,
	 * `gpio_pin_<n>` or `gpio_pin_<n>_analog`.
	 */
	entity_id: string;
	condition: AlertCondition;
	/** The limit. `above` and `below` need a number. */
	value: number | string | boolean;
	/**
	 * How long the condition must hold before the alert, and stop to hold before
	 * the return to normal. Default 0: at once.
	 */
	for_seconds?: number;
}

/** Most alerts that the config of one device can have. */
export const MAX_ALERTS_PER_DEVICE = 50;

/** The first problem of a list of alerts, for the CLI and the server. */
export function findAlertProblem(
	alerts: readonly AlertDeclaration[],
): { index: number; field: "value" | "entity_id"; message: string } | null {
	const seen = new Set<string>();
	for (const [index, alert] of alerts.entries()) {
		const { entity_id, condition, value, for_seconds = 0 } = alert;
		if (
			(condition === "above" || condition === "below") &&
			typeof value !== "number"
		) {
			return {
				index,
				field: "value",
				message: `The condition "${condition}" needs a number as value.`,
			};
		}
		const key = JSON.stringify([entity_id, condition, value, for_seconds]);
		if (seen.has(key)) {
			return {
				index,
				field: "entity_id",
				message: `The same alert for "${entity_id}" is there twice.`,
			};
		}
		seen.add(key);
	}
	return null;
}
