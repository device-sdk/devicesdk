import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import type { AppContext } from "../../types";

export class TestAlert extends BaseRoute {
	public schema = {
		tags: ["Admin"],
		summary: "Send a test alert to every configured target",
		operationId: "admin-alerts-test",
		responses: {
			"200": {
				description: "Outcome per target (a failed target is still a 200)",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							deliveries: z.array(
								z.object({
									target: z.enum(["webhook", "ntfy"]),
									ok: z.boolean(),
									status: z.number().nullable(),
									error: z.string().nullable(),
								}),
							),
						}),
					}),
				),
			},
			"409": { description: "No alert target is configured" },
		},
	};

	public async handle(c: AppContext) {
		if (!c.env.alerts.enabled) {
			return c.json(
				{
					success: false,
					error: "Alerts are disabled.",
					code: "alerts_disabled",
					hint: "Set ALERT_WEBHOOK_URL and/or ALERT_NTFY_URL on the server and restart it.",
				},
				409,
			);
		}
		return c.json({
			success: true,
			result: { deliveries: await c.env.alerts.sendTest() },
		});
	}
}
