import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProject } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class DeleteEnvVar extends BaseRoute {
	public schema = {
		tags: ["Env Vars"],
		summary: "Delete a single environment variable",
		operationId: "env-vars-delete",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				key: z.string().min(1).max(64),
			}),
		},
		responses: {
			"200": {
				description: "Env var deleted",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							deleted: z.boolean(),
							key: z.string(),
						}),
					}),
				),
			},
			"404": {
				description: "Project or env var not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, key } = data.params;

		const project = await resolveProject(c, projectId);
		if (project instanceof Response) return project;

		const result = await c.env.DB.prepare(
			"DELETE FROM project_env_vars WHERE project_id = ? AND key = ?",
		)
			.bind(project.id, key)
			.run();

		if (result.meta.changes === 0) {
			return c.json({ success: false, error: "Env var not found" }, 404);
		}

		return c.json({
			success: true,
			result: { deleted: true, key },
		});
	}
}
