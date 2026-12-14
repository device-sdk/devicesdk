import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import type { AppContext, tableDevices, tableProjects } from "../../types";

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
		const user = c.get("user");
		const qb = c.env.qb;
		const project = await qb
			.fetchOne<tableProjects>({
				tableName: "projects",
				where: {
					conditions: ["user_id = ?1", "project_slug = ?2"],
					params: [user.id, projectId],
				},
			})
			.execute()
			.then((p) => p.results);
		if (!project)
			return c.json({ success: false, error: "Project not found" }, 404);
		const device = await qb
			.fetchOne<tableDevices>({
				tableName: "devices",
				where: {
					conditions: ["project_id = ?1", "device_slug = ?2"],
					params: [project.id, deviceId],
				},
			})
			.execute()
			.then((d) => d.results);
		if (!device)
			return c.json({ success: false, error: "Device not found" }, 404);
		const attempt = c.env.qb.db
			.query(
				"SELECT id, target, build, nonce, status, bytes_served, result_code, created_at, updated_at FROM ota_attempts WHERE device_id = ?1 ORDER BY id DESC LIMIT 1",
			)
			.get(device.id);
		return c.json({ success: true, result: { attempt: attempt ?? null } });
	}
}
