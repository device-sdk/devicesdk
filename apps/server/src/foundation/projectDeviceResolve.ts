import type { Database } from "bun:sqlite";
import { z } from "zod";
import type {
	AppContext,
	ProjectRole,
	tableDevices,
	tableProjects,
} from "../types";
import { matchRouteScope } from "./routeScopes";

export const projectRoleSchema = z
	.enum(["owner", "edit", "view"])
	.describe("What you may do in this project.");

export type AccessibleProject = tableProjects & {
	role: ProjectRole;
	owner_email: string;
};

/**
 * The project with this slug that the user owns or that is shared with them.
 * There is at most one: sharing and creating refuse a slug that the person
 * already has.
 */
export function findProject(
	db: Database,
	userId: string,
	slug: string,
): AccessibleProject | null {
	return db
		.query<AccessibleProject, [string, string]>(
			`SELECT p.*, IIF(p.user_id = ?1, 'owner', m.role) AS role, u.email AS owner_email
			 FROM projects p
			 JOIN user u ON u.id = p.user_id
			 LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?1
			 WHERE p.project_slug = ?2 AND (p.user_id = ?1 OR m.user_id IS NOT NULL)
			 ORDER BY p.user_id = ?1 DESC`,
		)
		.get(userId, slug);
}

/**
 * Finds a project that the authenticated user may use for this request, or
 * returns the 404 or 403 response. The role follows the scope of the route:
 * `view` allows the `read` routes, `edit` also `write` and `hardware`, and only
 * the owner has the `admin` ones.
 */
export async function resolveProject(
	c: AppContext,
	projectId: string,
	options: { anyRole?: boolean } = {},
): Promise<AccessibleProject | Response> {
	const project = findProject(c.env.qb.db, c.get("user").id, projectId);
	if (!project) {
		return c.json({ success: false, error: "Project not found" }, 404);
	}
	if (project.role === "owner" || options.anyRole) return project;
	const policy = matchRouteScope(c.req.method, c.req.path)?.policy;
	if (policy === "read") return project;
	const editable = policy === "write" || policy === "hardware";
	if (project.role === "edit" && editable) return project;
	return c.json(
		{
			success: false,
			error: editable
				? "You can only view this project."
				: "Only the owner of this project can do this.",
			code: "insufficient_role",
			hint: editable
				? "Ask the owner of the project to let you edit it."
				: "Ask the owner of the project to do it.",
			docs: "https://docs.devicesdk.com/errors/insufficient_scope/#insufficient_role",
		},
		403,
	);
}

/**
 * Resolves a (project, device) pair that the authenticated user may use.
 *
 * Every device endpoint needs the same two lookups: find the project by
 * slug and access, then find the device by `(project_id, device_slug)`.
 * This helper centralizes the pattern and returns the error response on a
 * miss - callers must check `instanceof Response` and forward if so.
 *
 * Usage:
 * ```ts
 * const resolved = await resolveProjectAndDevice(c, projectId, deviceId);
 * if (resolved instanceof Response) return resolved;
 * const { project, device } = resolved;
 * ```
 */
export async function resolveProjectAndDevice(
	c: AppContext,
	projectId: string,
	deviceId: string,
): Promise<{ project: AccessibleProject; device: tableDevices } | Response> {
	const project = await resolveProject(c, projectId);
	if (project instanceof Response) return project;

	const device = await c
		.get("qb")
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

	return { project, device };
}
