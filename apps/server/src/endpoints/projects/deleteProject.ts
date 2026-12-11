import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import type { AppContext, tableProjects } from "../../types";

export class DeleteProject extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Delete a project and all its devices",
		operationId: "projects-delete",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Project deleted successfully",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							deleted: z.boolean(),
							project_slug: z.string(),
						}),
					}),
				),
			},
			"404": {
				description: "Project not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId } = data.params;

		// Find the project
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

		if (!project) {
			return c.json({ success: false, error: "Project not found" }, 404);
		}

		// Delete the project's device-scoped rows and the project in one
		// transaction. device_kv/device_logs have no FK to devices, and
		// device_usage has no FK at all, so they would otherwise survive the
		// cascade delete as orphans.
		await c.env.DB.batch([
			c.env.DB.prepare(
				"DELETE FROM device_kv WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare(
				"DELETE FROM device_logs WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare("DELETE FROM device_usage WHERE project_id = ?").bind(
				project.id,
			),
			c.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id),
		]);

		// Best-effort blob cleanup - DB delete already committed
		try {
			const r2 = c.env.SCRIPTS;
			const prefix = `${user.id}/${projectId}/`;
			const objects = await r2.list({ prefix });
			for (const obj of objects.objects) {
				await r2.delete(obj.key);
			}
		} catch (err) {
			logger.error(err as Error, "Unhandled error");
		}

		return c.json({
			success: true,
			result: {
				deleted: true,
				project_slug: projectId,
			},
		});
	}
}
