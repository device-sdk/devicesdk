import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	callDeviceMethod,
	methodNameSchema,
} from "../../foundation/deviceActions";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export const actionResponses = {
	"200": {
		description: "The method's return value (null when it returns nothing)",
		...contentJson(
			z.object({
				success: z.boolean(),
				result: z.object({ value: z.unknown() }),
			}),
		),
	},
	"404": {
		description:
			"Project or device not found, or no such callable method (code `method_not_found`)",
	},
	"409": {
		description:
			"The device has no deployed script (code `no_deployed_script`)",
	},
	"413": { description: "Body larger than 64 KiB" },
	"500": {
		description:
			"The method threw (code `script_error`) or returned a non-JSON value (code `result_not_serializable`)",
	},
	"504": {
		description: "No result within 30 seconds (code `action_timeout`)",
	},
};

export class CallDeviceMethod extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Call a public method of the device's deployed script",
		operationId: "devices-call-method",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
				method: methodNameSchema,
			}),
			body: contentJson(
				z.object({
					/** Positional arguments. */
					args: z.array(z.unknown()).max(16).default([]),
				}),
			),
		},
		responses: actionResponses,
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, method } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;
		const outcome = await callDeviceMethod(
			c.env,
			{
				userId: c.get("user").id,
				projectId: project.id,
				projectSlug: project.project_slug,
				deviceId: device.id,
				deviceSlug: device.device_slug,
			},
			method,
			data.body.args,
		);
		return c.json(outcome.body, outcome.status);
	}
}
