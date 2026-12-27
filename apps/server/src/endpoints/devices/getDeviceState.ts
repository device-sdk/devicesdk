import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import { fetchLatestStates } from "../../runtime/stateStore";
import type { AppContext } from "../../types";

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
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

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
