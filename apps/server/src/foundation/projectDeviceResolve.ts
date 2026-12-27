import type { AppContext, tableDevices, tableProjects } from "../types";

/** Finds a project of the authenticated user, or returns the 404 response. */
export async function resolveProject(
	c: AppContext,
	projectId: string,
): Promise<tableProjects | Response> {
	const project = await c
		.get("qb")
		.fetchOne<tableProjects>({
			tableName: "projects",
			where: {
				conditions: ["user_id = ?1", "project_slug = ?2"],
				params: [c.get("user").id, projectId],
			},
		})
		.execute()
		.then((p) => p.results);
	return project ?? c.json({ success: false, error: "Project not found" }, 404);
}

/**
 * Resolves a (project, device) pair scoped to the authenticated user.
 *
 * Every device endpoint needs the same two lookups: find the project by
 * `(user_id, project_slug)`, then find the device by `(project_id, device_slug)`.
 * This helper centralizes the pattern and returns a 404 JSON response on either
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
): Promise<{ project: tableProjects; device: tableDevices } | Response> {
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
