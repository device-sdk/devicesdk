import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class GetOtaStatus extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Latest OTA attempt for a device",
		operationId: "devices-ota-status",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": { description: "Attempt state (or null)" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;
		const attempt = c.env.qb.db
			.query(
				"SELECT id, target, build, status, bytes_served, result_code, created_at, updated_at FROM ota_attempts WHERE device_id = ?1 ORDER BY id DESC LIMIT 1",
			)
			.get(device.id);
		return c.json({ success: true, result: { attempt: attempt ?? null } });
	}
}
