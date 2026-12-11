import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { revokeDeviceTokens } from "../../foundation/deviceToken";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class RevokeDeviceToken extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Revoke the device credential",
		description:
			"Revokes the device's firmware token(s) and closes the live device " +
			"WebSocket. The device cannot reconnect until a new token is issued " +
			"(download firmware or rotate).",
		operationId: "devices-token-revoke",
		request: {
			params: z.object({
				projectId: z.string(),
				deviceId: z.string(),
			}),
		},
		responses: {
			"200": {
				description: "Whether a device token existed and was revoked",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ revoked: z.boolean() }),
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

		const changes = await revokeDeviceTokens(c, user.id, project.id, device.id);
		c.env.DEVICE.disconnect(project.id, device.id);

		return c.json({ success: true, result: { revoked: changes > 0 } }, 200);
	}
}
