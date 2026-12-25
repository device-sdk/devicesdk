import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import type { AppContext, tableProjects } from "../../types";

type ProjectRow = Pick<
	tableProjects,
	"id" | "project_slug" | "name" | "description" | "created_at"
> & { device_count: number };

export class ListProjects extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "List all projects",
		operationId: "projects-list",
		request: {
			query: z.object({
				page: z.coerce.number().int().min(1).default(1),
				per_page: z.coerce.number().int().min(1).max(100).default(50),
			}),
		},
		responses: {
			"200": {
				description: "Returns a paginated list of projects",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							items: z.array(
								z.object({
									id: z.string(),
									project_slug: z.string(),
									name: z.string().nullable(),
									description: z.string().nullable(),
									device_count: z.number().int(),
									created_at: z.number(),
								}),
							),
							page: z.number().int(),
							per_page: z.number().int(),
							has_more: z.boolean(),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const user = c.get("user");
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { page, per_page } = data.query;

		const { results: projects = [] } = await qb
			.fetchAll<ProjectRow>({
				tableName: "projects",
				fields: [
					"id",
					"project_slug",
					"name",
					"description",
					"created_at",
					"(SELECT COUNT(*) FROM devices WHERE devices.project_id = projects.id) AS device_count",
				],
				where: {
					conditions: ["user_id = ?1"],
					params: [user.id],
				},
				orderBy: "created_at DESC",
				limit: per_page + 1,
				offset: (page - 1) * per_page,
			})
			.execute();

		const has_more = projects.length > per_page;
		if (has_more) projects.pop();

		return c.json(
			{
				success: true,
				result: {
					items: projects,
					page,
					per_page,
					has_more,
				},
			},
			200,
		);
	}
}
