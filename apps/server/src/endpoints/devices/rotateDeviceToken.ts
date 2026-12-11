import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { rotateDeviceToken } from "../../foundation/deviceToken";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class RotateDeviceToken extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Rotate the device credential",
		description:
			"Revokes the device's current firmware token, mints a new bound one and " +
			"closes the live device WebSocket. The raw token is returned once; flash " +
			"it to the device (or download the firmware) to reconnect.",
		operationId: "devices-token-rotate",
		request: {
			params: z.object({
				projectId: z.string(),
				deviceId: z.string(),
			}),
		},
		responses: {
			"200": {
				description: "New device token (shown once)",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							id: z.string(),
							token: z.string(),
							last_four: z.string(),
							created_at: z.number(),
							description: z.string(),
							scopes: z.array(z.string()),
						}),
					}),
				),
			},
			"404": { description: "Project or device not found" },
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		const issued = await rotateDeviceToken(c, user.id, project.id, device.id);
		// A credential that was just revoked must not keep its socket open.
		c.env.DEVICE.disconnect(project.id, device.id);

		return c.json({ success: true, result: issued }, 200);
	}
}
