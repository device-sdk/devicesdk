import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { getDeviceStub } from "../../foundation/deviceHandle";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDevices } from "../../types";

export class UpdateDevice extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Update a device",
		operationId: "devices-update",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
			body: contentJson(
				z.object({
					name: z.string().max(100).optional(),
					description: z.string().max(500).optional(),
					alerts_muted: z.boolean().optional(),
					auto_rollback: z
						.boolean()
						.optional()
						.describe(
							"Go back to the previous version when a new one fails right after its deploy (default true).",
						),
					keep_awake: z
						.boolean()
						.optional()
						.describe(
							"Do not let the script send the device to deep sleep, to update or examine it (default false).",
						),
				}),
			),
		},
		responses: {
			"200": {
				description: "Returns the updated device",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							id: z.string(),
							device_id: z.string(),
							name: z.string().nullable(),
							description: z.string().nullable(),
							alerts_muted: z.boolean(),
							auto_rollback: z.boolean(),
							keep_awake: z.boolean(),
							updated_at: z.number(),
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
		const params: { projectId: string; deviceId: string } = data.params;
		const body: {
			name?: string;
			description?: string;
			alerts_muted?: boolean;
			auto_rollback?: boolean;
			keep_awake?: boolean;
		} = data.body;
		const { projectId, deviceId } = params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { device } = resolved;

		const now = Date.now();
		const updateData: Partial<Omit<tableDevices, "name" | "description">> & {
			name?: string | null;
			description?: string | null;
		} = {
			updated_at: now,
		};

		if (body.name !== undefined) {
			updateData.name = body.name || null;
		}
		if (body.description !== undefined) {
			updateData.description = body.description || null;
		}

		if (body.alerts_muted !== undefined) {
			updateData.alerts_muted = body.alerts_muted ? 1 : 0;
		}

		if (body.auto_rollback !== undefined) {
			updateData.auto_rollback = body.auto_rollback ? 1 : 0;
		}

		if (body.keep_awake !== undefined) {
			updateData.keep_awake = body.keep_awake ? 1 : 0;
		}

		await qb
			.update({
				tableName: "devices",
				data: updateData,
				where: {
					conditions: ["id = ?1"],
					params: [device.id],
				},
			})
			.execute();
		if (body.keep_awake === false) {
			getDeviceStub(c.env, device.project_id, device.id).allowSleep();
		}

		return c.json({
			success: true,
			result: {
				id: device.id,
				device_id: device.device_slug,
				name: body.name !== undefined ? body.name || null : device.name,
				description:
					body.description !== undefined
						? body.description || null
						: device.description,
				alerts_muted: body.alerts_muted ?? Boolean(device.alerts_muted),
				auto_rollback: body.auto_rollback ?? Boolean(device.auto_rollback),
				keep_awake: body.keep_awake ?? Boolean(device.keep_awake),
				updated_at: now,
			},
		});
	}
}
