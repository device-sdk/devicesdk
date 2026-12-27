import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	findProject,
	resolveProject,
} from "../../foundation/projectDeviceResolve";
import type { AppContext, ProjectRole } from "../../types";

const params = z.object({ projectId: z.string().min(1).max(36) });
const role = z
	.enum(["view", "edit"])
	.describe(
		"`view` sees everything and changes nothing. `edit` also changes the project, deploys scripts and controls the devices, but cannot delete, share, or manage tokens and webhooks.",
	);
const member = z.object({
	user_id: z.string(),
	email: z.string(),
	name: z.string().nullable(),
	role: z.enum(["owner", "edit", "view"]),
	created_at: z.number(),
});
type Member = z.infer<typeof member>;

export class ListProjectMembers extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "List the people of a project",
		description: "The owner first, then the accounts it is shared with.",
		operationId: "projects-members-list",
		request: { params },
		responses: {
			"200": {
				description: "The people",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ members: z.array(member) }),
					}),
				),
			},
			"404": { description: "Project not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const project = await resolveProject(c, data.params.projectId);
		if (project instanceof Response) return project;
		const members = c.env.qb.db
			.query<Member, [string]>(
				`SELECT u.id AS user_id, u.email, u.name, 'owner' AS role, p.created_at
				 FROM projects p JOIN user u ON u.id = p.user_id WHERE p.id = ?1
				 UNION ALL
				 SELECT u.id, u.email, u.name, m.role, m.created_at
				 FROM project_members m JOIN user u ON u.id = m.user_id
				 WHERE m.project_id = ?1
				 ORDER BY 5`,
			)
			.all(project.id);
		return c.json({ success: true, result: { members } });
	}
}

export class SetProjectMember extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Share a project with another account",
		description:
			"The person needs an account on this server. For a person who already has access, it changes the role.",
		operationId: "projects-members-set",
		request: {
			params,
			body: contentJson(z.object({ email: z.email().max(254), role })),
		},
		responses: {
			"200": {
				description: "The person with the new role",
				...contentJson(z.object({ success: z.boolean(), result: member })),
			},
			"404": { description: "Project not found, or no account has this email" },
			"409": {
				description:
					"It is the owner, or the person already has a project with the same slug",
			},
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId } = data.params;
		const project = await resolveProject(c, projectId);
		if (project instanceof Response) return project;
		const { db } = c.env.qb;
		const newRole: ProjectRole = data.body.role;
		const user = db
			.query<{ id: string; email: string; name: string | null }, [string]>(
				"SELECT id, email, name FROM user WHERE email = ?1",
			)
			.get(data.body.email.toLowerCase());
		if (!user) {
			return c.json(
				{
					success: false,
					error: "No account on this server has this email.",
					hint: "The person creates an account first, on the sign-in page of this server.",
				},
				404,
			);
		}
		const same = findProject(db, user.id, projectId);
		if (user.id === project.user_id || (same && same.id !== project.id)) {
			return c.json(
				{
					success: false,
					error:
						same?.id === project.id
							? "This person owns the project."
							: `This person already has a project with the slug ${projectId}, and cannot have two.`,
				},
				409,
			);
		}
		const row = db
			.query<{ created_at: number }, [string, string, string, number]>(
				`INSERT INTO project_members (project_id, user_id, role, created_at)
				 VALUES (?1, ?2, ?3, ?4)
				 ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role
				 RETURNING created_at`,
			)
			.get(project.id, user.id, newRole, Date.now());
		return c.json({
			success: true,
			result: {
				user_id: user.id,
				email: user.email,
				name: user.name,
				role: newRole,
				created_at: row?.created_at,
			},
		});
	}
}

export class RemoveProjectMember extends BaseRoute {
	public schema = {
		tags: ["Projects"],
		summary: "Stop sharing a project with an account",
		description:
			"For the owner. A person can also remove themselves, to leave the project.",
		operationId: "projects-members-remove",
		request: { params: params.extend({ userId: z.string().min(1).max(64) }) },
		responses: {
			"200": {
				description: "The person has no access from now on",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({ deleted: z.boolean(), user_id: z.string() }),
					}),
				),
			},
			"404": { description: "Project or person not found" },
		},
	};

	public async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId, userId } = data.params;
		const project = await resolveProject(c, projectId, {
			anyRole: userId === c.get("user").id,
		});
		if (project instanceof Response) return project;
		const { changes } = c.env.qb.db
			.query(
				"DELETE FROM project_members WHERE project_id = ?1 AND user_id = ?2",
			)
			.run(project.id, userId);
		if (changes === 0) {
			return c.json(
				{ success: false, error: "The project is not shared with this person" },
				404,
			);
		}
		c.env.DEVICE.closeWatchers(userId, project.id);
		return c.json({
			success: true,
			result: { deleted: true, user_id: userId },
		});
	}
}
