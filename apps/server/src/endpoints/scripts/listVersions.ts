import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDeviceScripts } from "../../types";

export class ListVersions extends BaseRoute {
	public schema = {
		tags: ["Scripts"],
		summary: "List all script versions for a device",
		operationId: "scripts-versions-list",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Returns a list of script versions",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.array(
							z.object({
								version_id: z.string(),
								message: z.string().nullable(),
								is_current: z.boolean(),
								verified: z
									.boolean()
									.describe("It ran for a minute without failing."),
								created_at: z.number(),
							}),
						),
					}),
				),
			},
			"404": {
				description: "Project or device not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Get all versions for this device, ordered by created_at desc
		const versionsResult = await qb
			.fetchAll<tableDeviceScripts>({
				tableName: "device_scripts",
				where: {
					conditions: ["device_id = ?1"],
					params: [device.id],
				},
				orderBy: ["created_at DESC", "id DESC"],
			})
			.execute();
		const versions = versionsResult.results || [];

		return c.json({
			success: true,
			result: versions.map((v: tableDeviceScripts) => ({
				version_id: v.version_id,
				message: v.message || null,
				is_current: v.version_id === device.current_version_id,
				verified: Boolean(v.verified_at),
				created_at: v.created_at,
			})),
		});
	}
}
