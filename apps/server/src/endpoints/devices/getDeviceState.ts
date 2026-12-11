import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { fetchLatestStates } from "../../runtime/stateStore";
import type { AppContext, tableDevices, tableProjects } from "../../types";

/**
 * GET /v1/projects/:projectId/devices/:deviceId/state
 *
 * Last-known value per entity emitted by `DEVICE.emitState(...)`. Values are
 * JSON-parsed; rows written by a future/older server that cannot be parsed are
 * skipped rather than failing the whole response.
 */
export class GetDeviceState extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "List the last-known entity state values for a device",
		operationId: "devices-get-state",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Last-known value per entity, ordered by entity id",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							states: z.array(
								z.object({
									entity_id: z.string(),
									value: z.unknown(),
									source: z.string(),
									updated_at: z.number(),
								}),
							),
						}),
					}),
				),
			},
			"404": {
				description: "Project or device not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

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

		if (!device) {
			return c.json({ success: false, error: "Device not found" }, 404);
		}

		const states = fetchLatestStates(qb.db, device.id).flatMap((row) => {
			let value: unknown;
			try {
				value = JSON.parse(row.value);
			} catch {
				return [];
			}
			return [
				{
					entity_id: row.entity_id,
					value,
					source: row.source,
					updated_at: row.updated_at ?? 0,
				},
			];
		});

		return c.json({ success: true, result: { states } });
	}
}
