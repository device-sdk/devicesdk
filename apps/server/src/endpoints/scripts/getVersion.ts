import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDeviceScripts } from "../../types";
import { alertRuleFields } from "../devices/alertRules";

export class GetVersion extends BaseRoute {
	public schema = {
		tags: ["Scripts"],
		summary: "Get a specific script version",
		operationId: "scripts-version-get",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
				versionId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Returns the script content for the specified version",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							version_id: z.string(),
							message: z.string().nullable(),
							script: z.string(),
							alerts: z
								.array(z.object(alertRuleFields))
								.describe("The alerts that came with this version."),
							created_at: z.number(),
						}),
					}),
				),
			},
			"404": {
				description: "Project, device, or version not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, versionId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Validate version exists
		const version = await qb
			.fetchOne<tableDeviceScripts>({
				tableName: "device_scripts",
				where: {
					conditions: ["device_id = ?1", "version_id = ?2"],
					params: [device.id, versionId],
				},
			})
			.execute()
			.then((v) => v.results);

		if (!version) {
			return c.json({ success: false, error: "Version not found" }, 404);
		}

		// Fetch script content from R2
		const r2 = c.env.SCRIPTS;
		const scriptKey = `${project.user_id}/${projectId}/${deviceId}/${versionId}.js`;
		const scriptObject = await r2.get(scriptKey);

		if (!scriptObject) {
			return c.json(
				{ success: false, error: "Script file not found in storage" },
				404,
			);
		}

		const script = await scriptObject.text();

		return c.json({
			success: true,
			result: {
				version_id: version.version_id,
				message: version.message || null,
				script,
				alerts: JSON.parse(version.alerts ?? "[]"),
				created_at: version.created_at,
			},
		});
	}
}
