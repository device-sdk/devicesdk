import {
	ALERT_CONDITIONS,
	findAlertProblem,
	MAX_ALERTS_PER_DEVICE,
} from "@devicesdk/core";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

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

/** The alerts that come with a script version. */
export const versionAlertsSchema = z
	.array(z.object(alertRuleFields))
	.max(MAX_ALERTS_PER_DEVICE)
	.superRefine((alerts, ctx) => {
		const problem = findAlertProblem(alerts);
		if (!problem) return;
		const { index, field, message } = problem;
		ctx.addIssue({ code: "custom", path: [index, field], message });
	})
	.optional()
	.describe(
		"The alerts by value of this version. They replace those of the earlier version; alerts added by hand stay. Omit it to change nothing, and send an empty list to remove them.",
	);

const ruleShape = z.object({
	id: z.string(),
	name: z.string().nullable(),
	entity_id: z.string(),
	condition: z.enum(ALERT_CONDITIONS),
	value: z.union([z.number(), z.string(), z.boolean()]),
	for_seconds: z.number(),
	firing: z.boolean(),
	fired_at: z.number().nullable(),
	source: z
		.enum(["code", "manual"])
		.describe(
			"`code`: it came with the script (`alerts` in devicesdk.ts), and the next deploy can change it.",
		),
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
		const problem = findAlertProblem([body]);
		if (problem) {
			return c.json({ success: false, error: problem.message }, 400);
		}
		const { rules } = c.env.alerts;
		const manual = rules
			.list(resolved.device.id)
			.filter(({ source }) => source === "manual");
		if (manual.length >= MAX_ALERTS_PER_DEVICE) {
			return c.json(
				{
					success: false,
					error: `Limit reached. Cannot exceed ${MAX_ALERTS_PER_DEVICE} alerts per device.`,
				},
				422,
			);
		}
		const rule = rules.create(resolved.device.id, body);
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
