import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDeviceEntityConfigs } from "../../types";
import { HaEntityDeclarationSchema } from "./upsertDeviceEntities";

/**
 * GET /v1/projects/:projectId/devices/:deviceId/entities
 *
 * Returns the Home Assistant (or equivalent) entity declarations associated
 * with a device. These are uploaded on `devicesdk deploy` when the user sets
 * `ha.entities` in their `devicesdk.ts` config.
 */
export class GetDeviceEntities extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "List HA entity declarations for a device",
		operationId: "devices-list-entities",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Returns the entity declarations for this device",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							entities: z.array(z.record(z.string(), z.unknown())),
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

		const { results: rows } = await qb
			.fetchAll<tableDeviceEntityConfigs>({
				tableName: "device_entity_configs",
				where: {
					conditions: ["device_id = ?1"],
					params: [device.id],
				},
			})
			.execute();

		const entities = (rows ?? []).flatMap((row: tableDeviceEntityConfigs) => {
			let parsed: unknown;
			try {
				parsed = JSON.parse(row.config);
			} catch {
				return [];
			}
			const result = HaEntityDeclarationSchema.safeParse(parsed);
			if (!result.success) {
				return [];
			}
			return [result.data];
		});

		return c.json({
			success: true,
			result: { entities },
		});
	}
}
