import { INTERNAL_KEY_PREFIX, MAX_KV_KEY_LENGTH } from "@devicesdk/core/engine";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { KV_INSPECTOR_MAX_KEY_LENGTH } from "../../foundation/consts";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext } from "../../types";

const params = z.object({
	projectId: z.string().min(1).max(36),
	deviceId: z.string().min(1).max(36),
	key: z.string().min(1).max(KV_INSPECTOR_MAX_KEY_LENGTH),
});

/** Writes one KV entry, with the same rules as `DEVICE.kv.put` in the script. */
export class PutDeviceKv extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Write a persisted KV entry",
		operationId: "devices-put-kv",
		request: {
			params: params.extend({ key: z.string().min(1).max(MAX_KV_KEY_LENGTH) }),
			body: contentJson(
				z.object({
					value: z
						.unknown()
						.describe("Any JSON value, up to 64 KB when serialized."),
				}),
			),
		},
		responses: {
			"200": {
				description: "Written; the script reads it with its next `kv.get`",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ key: z.string() }),
					}),
				),
			},
			"400": { description: "Reserved key, or value missing or too large" },
			"404": { description: "Project or device not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, key } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		if (data.body.value === undefined) {
			return c.json({ success: false, error: "`value` is required" }, 400);
		}
		try {
			await c.env.DEVICE.get(resolved.project.id, resolved.device.id).kvPut(
				key,
				data.body.value,
			);
		} catch (error) {
			return c.json({ success: false, error: (error as Error).message }, 400);
		}
		return c.json({ success: true, result: { key } });
	}
}

export class DeleteDeviceKv extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Delete a persisted KV entry",
		operationId: "devices-delete-kv",
		request: { params },
		responses: {
			"200": {
				description: "Deleted",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ deleted: z.boolean(), key: z.string() }),
					}),
				),
			},
			"404": { description: "Project, device or KV key not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, key } = data.params;
		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const session = c.env.DEVICE.get(resolved.project.id, resolved.device.id);
		// A reserved key answers like a missing one, as in the read endpoints.
		if (key.startsWith(INTERNAL_KEY_PREFIX) || !(await session.kvDelete(key))) {
			return c.json({ success: false, error: "KV key not found" }, 404);
		}
		return c.json({ success: true, result: { deleted: true, key } });
	}
}
