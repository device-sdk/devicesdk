import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import { resolveProject } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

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
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId } = data.params;

		const project = await resolveProject(c, projectId);
		if (project instanceof Response) return project;

		// Collect live device ids before the transaction deletes them, so the
		// in-memory sessions can be destroyed after the DB commit.
		const projectDevices = await c.env.DB.prepare(
			"SELECT id FROM devices WHERE project_id = ?",
		)
			.bind(project.id)
			.all<{ id: string }>();

		// Delete the project's device-scoped rows and the project in one
		// transaction. device_kv/device_logs have no FK to devices, and
		// device_usage has no FK at all, so they would otherwise survive the
		// cascade delete as orphans.
		const statements = [
			c.env.DB.prepare(
				"DELETE FROM device_kv WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare(
				"DELETE FROM device_logs WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare(
				"DELETE FROM device_entity_states WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare(
				"DELETE FROM device_entity_state_latest WHERE device_id IN (SELECT id FROM devices WHERE project_id = ?)",
			).bind(project.id),
			c.env.DB.prepare("DELETE FROM device_usage WHERE project_id = ?").bind(
				project.id,
			),
		];
		for (const device of projectDevices.results) {
			statements.push(
				c.env.DB.prepare(
					"DELETE FROM tokens WHERE user_id = ? AND managed = 1 AND description = ?",
				).bind(
					project.user_id,
					`${project.id}:${device.id} authentication token`,
				),
			);
		}
		statements.push(
			c.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id),
		);
		await c.env.DB.batch(statements);

		// Stop the sessions only after the DB commit: a failed transaction
		// leaves the devices intact and connectable.
		for (const device of projectDevices.results) {
			c.env.DEVICE.destroy(project.id, device.id);
		}

		// Best-effort blob cleanup - DB delete already committed. list() pages
		// at 1000 keys, so follow the cursor until every page is drained (a
		// project at its device/version limits holds well over one page).
		try {
			const r2 = c.env.SCRIPTS;
			const prefix = `${project.user_id}/${projectId}/`;
			let cursor: string | undefined;
			do {
				const listed = await r2.list({ prefix, cursor });
				for (const obj of listed.objects) {
					await r2.delete(obj.key);
				}
				cursor = listed.truncated ? listed.cursor : undefined;
			} while (cursor);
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
