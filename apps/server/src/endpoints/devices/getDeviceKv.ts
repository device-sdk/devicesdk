import { INTERNAL_KEY_PREFIX } from "@devicesdk/core/engine";
import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	KV_INSPECTOR_MAX_KEY_LENGTH,
	KV_INSPECTOR_MAX_VALUE_BYTES,
} from "../../foundation/consts";
import { truncateKvValue } from "../../foundation/kvInspector";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDeviceKv } from "../../types";

const kvEntrySchema = z.object({
	key: z.string(),
	value: z.string().nullable(),
	updated_at: z.number(),
	truncated: z.boolean(),
	value_bytes: z.number().int().nonnegative(),
});

/**
 * GET /v1/projects/:projectId/devices/:deviceId/kv/:key
 *
 * Reads one user-visible KV entry. Reserved `__internal:` keys answer the same
 * generic 404 as a missing key so their existence is never disclosed. The value
 * uses the same byte cap and truncation flag as the list endpoint.
 */
export class GetDeviceKv extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "Read a single persisted KV entry (read-only)",
		operationId: "devices-get-kv",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
				key: z.string().min(1).max(KV_INSPECTOR_MAX_KEY_LENGTH),
			}),
		},
		responses: {
			"200": {
				description:
					"The KV entry with the returned value (possibly truncated)",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							entry: kvEntrySchema,
							max_value_bytes: z.number().int(),
						}),
					}),
				),
			},
			"404": {
				description: "Project, device or KV key not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId, key } = data.params;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { device } = resolved;

		if (key.startsWith(INTERNAL_KEY_PREFIX)) {
			return c.json({ success: false, error: "KV key not found" }, 404);
		}

		const row = c
			.get("qb")
			.db.query(
				`SELECT device_id, key, value, updated_at FROM device_kv
				 WHERE device_id = ?1 AND key = ?2 AND key NOT GLOB '__internal:*'`,
			)
			.get(device.id, key) as tableDeviceKv | null;

		if (!row) {
			return c.json({ success: false, error: "KV key not found" }, 404);
		}

		return c.json({
			success: true,
			result: {
				entry: {
					key: row.key,
					updated_at: row.updated_at,
					...truncateKvValue(row.value, KV_INSPECTOR_MAX_VALUE_BYTES),
				},
				max_value_bytes: KV_INSPECTOR_MAX_VALUE_BYTES,
			},
		});
	}
}
