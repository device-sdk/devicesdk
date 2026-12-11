import type { AppContext, tableTokens } from "../types";
import { hashToken } from "./tokenHash";

/**
 * Device credentials (plans/016 F1.2). A device token is bound to one
 * (project, device) UUID pair and carries only the `device` scope: it can open
 * that device's WebSocket and nothing else.
 *
 * The description keeps the F1.1 shape (`<projectId>:<deviceId> authentication
 * token`) because device/project deletion already removes managed tokens by
 * description (#257); the project_id/device_id columns are the binding used by
 * the auth path and by rotation.
 */
export function deviceTokenDescription(
	projectId: string,
	deviceId: string,
): string {
	return `${projectId}:${deviceId} authentication token`;
}

/** Removes every device token for this (project, device), including legacy rows. */
export async function revokeDeviceTokens(
	c: AppContext,
	userId: string,
	projectId: string,
	deviceId: string,
): Promise<number> {
	const res = await c.env.DB.prepare(
		`DELETE FROM tokens
		 WHERE user_id = ?1 AND managed = 1
		   AND ((project_id = ?2 AND device_id = ?3) OR description = ?4)`,
	)
		.bind(
			userId,
			projectId,
			deviceId,
			deviceTokenDescription(projectId, deviceId),
		)
		.run();
	return res.meta.changes;
}

export interface IssuedDeviceToken {
	id: string;
	token: string;
	last_four: string;
	created_at: number;
	description: string;
	scopes: ["device"];
}

/** Mints a new bound device token. The raw value is returned only here. */
export async function issueDeviceToken(
	c: AppContext,
	userId: string,
	projectId: string,
	deviceId: string,
): Promise<IssuedDeviceToken> {
	const rawToken = crypto.randomUUID().replaceAll("-", "");
	const tokenHash = await hashToken(rawToken, c.env.config.apiTokenSecret);
	const now = Date.now();
	const description = deviceTokenDescription(projectId, deviceId);
	const id = crypto.randomUUID();

	await c
		.get("qb")
		.insert<tableTokens>({
			tableName: "tokens",
			data: {
				id,
				user_id: userId,
				token_hash: tokenHash,
				last_four: rawToken.slice(-4),
				created_at: now,
				description,
				managed: 1,
				scope: "device",
				project_id: projectId,
				device_id: deviceId,
			},
		})
		.execute();

	return {
		id,
		token: rawToken,
		last_four: rawToken.slice(-4),
		created_at: now,
		description,
		scopes: ["device"],
	};
}

/** Revokes the previous token and issues a fresh bound one. */
export async function rotateDeviceToken(
	c: AppContext,
	userId: string,
	projectId: string,
	deviceId: string,
): Promise<IssuedDeviceToken> {
	await revokeDeviceTokens(c, userId, projectId, deviceId);
	return issueDeviceToken(c, userId, projectId, deviceId);
}
