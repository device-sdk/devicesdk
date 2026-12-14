import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { logger } from "../../foundation/logger";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

export class DeleteDevice extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Delete a device",
		operationId: "devices-delete",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
		},
		responses: {
			"200": {
				description: "Device deleted successfully",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							deleted: z.boolean(),
							device_id: z.string(),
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
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { project, device } = resolved;

		// Stop the live session first: close its sockets, timers and pending
		// commands so an in-flight script cannot keep logging/writing KV/usage
		// after the rows below are deleted.
		c.env.DEVICE.destroy(project.id, device.id);

		const tokenDescription = `${project.id}:${device.id} authentication token`;

		// device_kv/device_logs/device_usage have no FK to devices, so deleting
		// the device row alone leaves them orphaned forever. Delete the scoped
		// rows, the managed firmware token and the device in one transaction.
		await c.env.DB.batch([
			c.env.DB.prepare("DELETE FROM device_kv WHERE device_id = ?").bind(
				device.id,
			),
			c.env.DB.prepare("DELETE FROM device_logs WHERE device_id = ?").bind(
				device.id,
			),
			c.env.DB.prepare("DELETE FROM ota_attempts WHERE device_id = ?").bind(
				device.id,
			),
			c.env.DB.prepare(
				"DELETE FROM device_entity_states WHERE device_id = ?",
			).bind(device.id),
			c.env.DB.prepare(
				"DELETE FROM device_entity_state_latest WHERE device_id = ?",
			).bind(device.id),
			c.env.DB.prepare("DELETE FROM device_usage WHERE device_id = ?").bind(
				device.id,
			),
			c.env.DB.prepare(
				"DELETE FROM tokens WHERE user_id = ? AND managed = 1 AND description = ?",
			).bind(user.id, tokenDescription),
			c.env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(device.id),
		]);

		// Best-effort blob cleanup - DB delete already committed. list() pages
		// at 1000 keys, so follow the cursor until every page is drained.
		try {
			const r2 = c.env.SCRIPTS;
			const prefix = `${user.id}/${projectId}/${deviceId}/`;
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
				device_id: deviceId,
			},
		});
	}
}
