import type { Env } from "../types";

/**
 * Deletes every trace of a user: projects, devices, device scripts, script
 * blobs, device kv/logs/usage, env vars, tokens, CLI tokens, pending CLI/OAuth
 * auth codes and sessions. Called from the delete-account endpoint; deletion is
 * immediate with no grace period.
 *
 * The database deletes run in one transaction. device_kv/device_logs have no
 * FK to devices and device_usage has no FK at all, so they must be deleted
 * explicitly or a deleted account would leave them behind forever.
 */
export async function purgeUserData(env: Env, userId: string): Promise<void> {
	const projects = await env.DB.prepare(
		"SELECT id, project_slug FROM projects WHERE user_id = ?",
	)
		.bind(userId)
		.all<{ id: string; project_slug: string }>();

	// Collect live device ids before the transaction removes them, so their
	// in-memory sessions can be destroyed afterwards.
	const devicesByProject = new Map<string, string[]>();
	for (const project of projects.results) {
		const devices = await env.DB.prepare(
			"SELECT id FROM devices WHERE project_id = ?",
		)
			.bind(project.id)
			.all<{ id: string }>();
		devicesByProject.set(
			project.id,
			devices.results.map((d) => d.id),
		);
	}

	const deviceIds =
		"SELECT d.id FROM devices d JOIN projects p ON p.id = d.project_id WHERE p.user_id = ?";
	const projectIds = "SELECT id FROM projects WHERE user_id = ?";

	await env.DB.batch([
		env.DB.prepare(
			`DELETE FROM device_kv WHERE device_id IN (${deviceIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM device_logs WHERE device_id IN (${deviceIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM device_entity_states WHERE device_id IN (${deviceIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM device_entity_state_latest WHERE device_id IN (${deviceIds})`,
		).bind(userId),
		// Scope usage by project too: legacy rows for already-deleted devices
		// have no device row left to match.
		env.DB.prepare(
			`DELETE FROM device_usage WHERE project_id IN (${projectIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM device_scripts WHERE device_id IN (${deviceIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM project_env_vars WHERE project_id IN (${projectIds})`,
		).bind(userId),
		env.DB.prepare(
			`DELETE FROM devices WHERE project_id IN (${projectIds})`,
		).bind(userId),
		env.DB.prepare("DELETE FROM projects WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM tokens WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM cli_tokens WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM cli_auth_codes WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM oauth_auth_codes WHERE user_id = ?").bind(
			userId,
		),
		env.DB.prepare("DELETE FROM user_sessions WHERE user_id = ?").bind(userId),
		env.DB.prepare("DELETE FROM user WHERE id = ?").bind(userId),
	]);

	for (const [projectId, deviceIds] of devicesByProject) {
		for (const deviceId of deviceIds) {
			env.DEVICE.destroy(projectId, deviceId);
		}
	}

	// Projects of other people that were shared with this account.
	env.DEVICE.closeWatchers(userId);

	// Blob deletion is best-effort and runs after the DB commit; a leftover
	// blob is harmless and cannot resurrect the account.
	for (const project of projects.results) {
		try {
			const prefix = `${userId}/${project.project_slug}/`;
			let cursor: string | undefined;
			do {
				const listed = await env.SCRIPTS.list({ prefix, cursor });
				for (const obj of listed.objects) {
					await env.SCRIPTS.delete(obj.key);
				}
				cursor = listed.truncated ? listed.cursor : undefined;
			} while (cursor);
		} catch {
			// Best-effort cleanup only.
		}
	}
}
