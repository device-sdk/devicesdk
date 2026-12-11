import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	STATE_ENTITY_ID_REGEX,
	STATE_HISTORY_DEFAULT_LIMIT,
	STATE_HISTORY_MAX_LIMIT,
} from "../../foundation/consts";
import { downsampleStates, fetchStateHistory } from "../../runtime/stateStore";
import type { AppContext, tableDevices, tableProjects } from "../../types";

/**
 * GET /v1/projects/:projectId/devices/:deviceId/state/:entity
 *
 * History for one entity, ascending by created_at (ready to chart).
 *
 * Semantics: without `since` (and without `cursor`) the most recent `limit`
 * rows are returned, still in ascending order; with `since` rows are read
 * forward from that time. `until` bounds the end, `cursor` (from
 * `next_cursor`) continues a forward scan, and `downsample` keeps the last real
 * sample per time bucket (values are never averaged). A malformed/forged
 * cursor is a 400 `invalid_cursor`.
 */
export class GetDeviceStateHistory extends BaseRoute {
	public schema = {
		tags: ["Devices"],
		summary:
			"Get entity state history for a device (newest rows unless since is set)",
		operationId: "devices-get-state-history",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
				deviceId: z.string().min(1).max(36),
				entity: z
					.string()
					.min(1)
					.max(128)
					.regex(
						STATE_ENTITY_ID_REGEX,
						"Entity id must be lowercase letters, digits, underscore, dot or dash",
					),
			}),
			query: z.object({
				since: z.coerce.number().int().nonnegative().optional(),
				until: z.coerce.number().int().nonnegative().optional(),
				limit: z.coerce
					.number()
					.int()
					.min(1)
					.max(STATE_HISTORY_MAX_LIMIT)
					.optional(),
				cursor: z.string().max(128).optional(),
				downsample: z.coerce
					.number()
					.int()
					.min(2)
					.max(STATE_HISTORY_MAX_LIMIT)
					.optional(),
			}),
		},
		responses: {
			"200": {
				description: "History rows in ascending time order",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							states: z.array(
								z.object({
									entity_id: z.string(),
									value: z.unknown(),
									source: z.string(),
									created_at: z.number(),
								}),
							),
							next_cursor: z.string().nullable(),
						}),
					}),
				),
			},
			"400": {
				description: "Invalid entity id, cursor or query parameters",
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
		const { projectId, deviceId, entity } = data.params;
		const { since, until, limit, cursor, downsample } = data.query;

		if (since != null && until != null && since > until) {
			return c.json(
				{ success: false, error: "`since` must be <= `until`" },
				400,
			);
		}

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

		let page: ReturnType<typeof fetchStateHistory>;
		try {
			page = fetchStateHistory(qb.db, device.id, entity, {
				since,
				until,
				limit: limit ?? STATE_HISTORY_DEFAULT_LIMIT,
				cursor,
			});
		} catch (error) {
			if ((error as { code?: string }).code === "invalid_cursor") {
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
			throw error;
		}

		const rows = downsample
			? downsampleStates(page.states, downsample)
			: page.states;

		const states = rows.flatMap((row) => {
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
					created_at: row.created_at ?? 0,
				},
			];
		});

		return c.json({
			success: true,
			result: { states, next_cursor: page.next_cursor },
		});
	}
}
