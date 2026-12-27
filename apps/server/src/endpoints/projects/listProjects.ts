import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import { projectRoleSchema } from "../../foundation/projectDeviceResolve";
import type { AppContext, ProjectRole, tableProjects } from "../../types";

type ProjectRow = Pick<
	tableProjects,
	"id" | "project_slug" | "name" | "description" | "created_at"
> & { device_count: number; role: ProjectRole; owner_email: string };

export class ListProjects extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "List your projects and the ones shared with you",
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
									role: projectRoleSchema,
									owner_email: z.string(),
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
		const data = await this.getValidatedData<typeof this.schema>();
		const { page, per_page } = data.query;

		const projects = c.env.qb.db
			.query<ProjectRow, [string, number, number]>(
				`SELECT p.id, p.project_slug, p.name, p.description, p.created_at,
				        (SELECT COUNT(*) FROM devices WHERE project_id = p.id) AS device_count,
				        IIF(p.user_id = ?1, 'owner', m.role) AS role,
				        u.email AS owner_email
				 FROM projects p
				 JOIN user u ON u.id = p.user_id
				 LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?1
				 WHERE p.user_id = ?1 OR m.user_id IS NOT NULL
				 ORDER BY p.created_at DESC
				 LIMIT ?2 OFFSET ?3`,
			)
			.all(user.id, per_page + 1, (page - 1) * per_page);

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
