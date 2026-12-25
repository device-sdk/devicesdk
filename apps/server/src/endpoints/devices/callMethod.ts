import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	type ActionTarget,
	callDeviceMethod,
	listDeviceMethods,
	methodNameSchema,
} from "../../foundation/deviceActions";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDevices, tableProjects } from "../../types";

const deviceParams = z.object({
	projectId: z.string().min(1).max(36),
	deviceId: z.string().min(1).max(36),
});

function actionTarget(
	c: AppContext,
	{ project, device }: { project: tableProjects; device: tableDevices },
): ActionTarget {
	return {
		userId: c.get("user").id,
		projectId: project.id,
		projectSlug: project.project_slug,
		deviceId: device.id,
		deviceSlug: device.device_slug,
	};
}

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
			params: deviceParams.extend({ method: methodNameSchema }),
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
		const outcome = await callDeviceMethod(
			c.env,
			actionTarget(c, resolved),
			method,
			data.body.args,
		);
		return c.json(outcome.body, outcome.status);
	}
}

export class ListDeviceMethods extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "List the methods of the deployed script that can be called",
		operationId: "devices-list-methods",
		request: { params: deviceParams },
		responses: {
			"200": {
				description:
					"The methods, empty when nothing is deployed. `available` is false when the script does not load or does not answer.",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							available: z.boolean(),
							methods: z.array(
								z.object({
									name: z.string(),
									params: z
										.string()
										.describe("The parameters as written in the script."),
								}),
							),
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
		const methods = await listDeviceMethods(c.env, actionTarget(c, resolved));
		return c.json({
			success: true,
			result: { available: methods !== null, methods: methods ?? [] },
		});
	}
}
