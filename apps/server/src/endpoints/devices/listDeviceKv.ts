import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	KV_INSPECTOR_DEFAULT_LIMIT,
	KV_INSPECTOR_MAX_CURSOR_LENGTH,
	KV_INSPECTOR_MAX_LIMIT,
	KV_INSPECTOR_MAX_PREFIX_LENGTH,
	KV_INSPECTOR_MAX_VALUE_BYTES,
} from "../../foundation/consts";
import {
	decodeKvCursor,
	encodeKvCursor,
	truncateKvValue,
} from "../../foundation/kvInspector";
import { resolveProjectAndDevice } from "../../foundation/projectDeviceResolve";
import type { AppContext, tableDeviceKv } from "../../types";

const kvEntrySchema = z.object({
	key: z.string(),
	value: z.string().nullable(),
	updated_at: z.number(),
	truncated: z.boolean(),
	value_bytes: z.number().int().nonnegative(),
});

function serializeEntry(row: tableDeviceKv) {
	return {
		key: row.key,
		updated_at: row.updated_at,
		...truncateKvValue(row.value, KV_INSPECTOR_MAX_VALUE_BYTES),
	};
}

/**
 * GET /v1/projects/:projectId/devices/:deviceId/kv
 *
 * Read-only page of the device's user-visible KV (`DEVICE.kv`) entries, ordered
 * by key ascending. `__internal:` runtime keys are always hidden. Values are
 * the raw stored JSON text truncated at KV_INSPECTOR_MAX_VALUE_BYTES with an
 * explicit `truncated` flag; page size is capped at KV_INSPECTOR_MAX_LIMIT.
 */
export class ListDeviceKv extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary: "List a device's persisted KV entries (read-only, paginated)",
		operationId: "devices-list-kv",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
			}),
			query: z.object({
				prefix: z.string().max(KV_INSPECTOR_MAX_PREFIX_LENGTH).optional(),
				cursor: z.string().max(KV_INSPECTOR_MAX_CURSOR_LENGTH).optional(),
				limit: z.coerce
					.number()
					.int()
					.min(1)
					.max(KV_INSPECTOR_MAX_LIMIT)
					.optional(),
			}),
		},
		responses: {
			"200": {
				description:
					"Page of KV entries ordered by key, with optional prefix filter",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							entries: z.array(kvEntrySchema),
							next_cursor: z.string().nullable(),
							max_value_bytes: z.number().int(),
						}),
					}),
				),
			},
			"400": {
				description: "Invalid cursor or query parameters",
			},
			"404": {
				description: "Project or device not found",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, deviceId } = data.params;
		const { prefix, cursor, limit } = data.query;

		const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
		if (resolved instanceof Response) return resolved;
		const { device } = resolved;

		let afterKey: string | null = null;
		if (cursor !== undefined) {
			afterKey = decodeKvCursor(cursor);
			if (afterKey === null) {
				return c.json(
					{
						success: false,
						error: "Invalid cursor",
						code: "invalid_cursor",
						hint: "Use the `next_cursor` value from a previous response.",
					},
					400,
				);
			}
		}

		const pageSize = limit ?? KV_INSPECTOR_DEFAULT_LIMIT;
		const conditions = ["device_id = ?1", "key NOT GLOB '__internal:*'"];
		const params: (string | number)[] = [device.id];
		let idx = 2;
		if (prefix !== undefined && prefix.length > 0) {
			conditions.push(`substr(key, 1, length(?${idx})) = ?${idx}`);
			params.push(prefix);
			idx++;
		}
		if (afterKey !== null) {
			conditions.push(`key > ?${idx}`);
			params.push(afterKey);
			idx++;
		}
		params.push(pageSize + 1);

		const rows = c
			.get("qb")
			.db.query(
				`SELECT device_id, key, value, updated_at FROM device_kv
				 WHERE ${conditions.join(" AND ")}
				 ORDER BY key ASC LIMIT ?${idx}`,
			)
			.all(...params) as tableDeviceKv[];

		const hasMore = rows.length > pageSize;
		if (hasMore) rows.pop();
		const last = rows[rows.length - 1];
		const nextCursor = hasMore && last ? encodeKvCursor(last.key) : null;

		return c.json({
			success: true,
			result: {
				entries: rows.map(serializeEntry),
				next_cursor: nextCursor,
				max_value_bytes: KV_INSPECTOR_MAX_VALUE_BYTES,
			},
		});
	}
}
