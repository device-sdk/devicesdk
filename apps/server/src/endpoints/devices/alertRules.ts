import { contentJson } from "chanfana";
import { z } from "zod";
import { ALERT_CONDITIONS } from "../../alerts/valueRules";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

const MAX_RULES_PER_DEVICE = 50;

const deviceParams = z.object({
	projectId: z.string().min(1).max(36),
	deviceId: z.string().min(1).max(36),
});

/** Shared with the MCP tool. */
export const alertRuleFields = {
	name: z.string().trim().min(1).max(100).optional(),
	entity_id: z
		.string()
		.min(1)
		.max(128)
		.describe(
			"What the script sends with DEVICE.emitState, or `temperature` and `gpio_pin_<n>` for the readings of the board.",
		),
	condition: z.enum(ALERT_CONDITIONS),
	value: z
		.union([z.number(), z.string().max(255), z.boolean()])
		.describe("A number for `above` and `below`."),
	for_seconds: z
		.number()
		.int()
		.min(0)
		.max(86_400)
		.default(0)
		.describe(
			"How long the condition must hold before the alert, and stop to hold before the return to normal.",
		),
};

const ruleShape = z.object({
	id: z.string(),
	name: z.string().nullable(),
	entity_id: z.string(),
	condition: z.enum(ALERT_CONDITIONS),
	value: z.union([z.number(), z.string(), z.boolean()]),
	for_seconds: z.number(),
	firing: z.boolean(),
	fired_at: z.number().nullable(),
	created_at: z.number(),
});

export class ListAlertRules extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "List the alerts by value of a device",
		operationId: "devices-alert-rules-list",
		request: { params: deviceParams },
		responses: {
			"200": {
				description:
					"The rules. `delivery` is false when the server has no webhook or ntfy target (`ALERT_*`), so nothing is sent.",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							rules: z.array(ruleShape),
							delivery: z.boolean(),
						}),
					}),
				),
			},
			"404": { description: "Project or device not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		return c.json({
			success: true,
			result: {
				rules: c.env.alerts.rules.list(resolved.device.id),
				delivery: c.env.alerts.enabled,
			},
		});
	}
}

export class CreateAlertRule extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Alert when a value of a device crosses a limit",
		operationId: "devices-alert-rules-create",
		request: {
			params: deviceParams,
			body: contentJson(z.object(alertRuleFields)),
		},
		responses: {
			"201": {
				description: "The rule",
				...contentJson(z.object({ success: z.boolean(), result: ruleShape })),
			},
			"400": { description: "`above` and `below` need a number" },
			"404": { description: "Project or device not found" },
			"422": { description: "Too many rules on this device" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const { body } = data;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		if (
			(body.condition === "above" || body.condition === "below") &&
			typeof body.value !== "number"
		) {
			return c.json(
				{
					success: false,
					error: `The condition "${body.condition}" needs a number as value.`,
				},
				400,
			);
		}
		const { rules } = c.env.alerts;
		if (rules.list(resolved.device.id).length >= MAX_RULES_PER_DEVICE) {
			return c.json(
				{
					success: false,
					error: `Limit reached. Cannot exceed ${MAX_RULES_PER_DEVICE} alerts per device.`,
				},
				422,
			);
		}
		const rule = rules.create(resolved.device.id, {
			...body,
			name: body.name ?? null,
		});
		return c.json({ success: true, result: rule }, 201);
	}
}

export class DeleteAlertRule extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Delete an alert by value",
		operationId: "devices-alert-rules-delete",
		request: { params: deviceParams.extend({ ruleId: z.string().max(64) }) },
		responses: {
			"200": {
				description: "Rule deleted",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ deleted: z.boolean(), id: z.string() }),
					}),
				),
			},
			"404": { description: "Project, device or rule not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, ruleId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		if (!c.env.alerts.rules.delete(resolved.device.id, ruleId)) {
			return c.json({ success: false, error: "Alert not found" }, 404);
		}
		return c.json({ success: true, result: { deleted: true, id: ruleId } });
	}
}
