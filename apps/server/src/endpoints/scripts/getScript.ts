import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class GetScript extends BaseRoute {
	public schema = {
		tags: ["Scripts"],
		summary: "Get the current deployed script for a device",
		operationId: "scripts-get",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Returns the current script",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							version_id: z.string().nullable(),
							script: z.string(),
						}),
					}),
				),
			},
			"404": {
				description: "Project, device, or script not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Get the script from R2
		const r2 = c.env.SCRIPTS;
		const scriptObj = await r2.get(
			`${project.user_id}/${projectId}/${deviceId}/latest.js`,
		);

		if (!scriptObj) {
			return c.json(
				{
					success: false,
					error: "No script uploaded for this device",
					// Stable code: MCP maps this 404 to a successful empty script
					// instead of a not_found, without matching on the message.
					code: "no_script_uploaded",
				},
				404,
			);
		}

		const script = await scriptObj.text();

		return c.json({
			success: true,
			result: {
				version_id: device.current_version_id || null,
				script: script,
			},
		});
	}
}
