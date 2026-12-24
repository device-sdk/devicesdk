import type { Database } from "bun:sqlite";
import type { AppContext } from "../types";
import { hashToken } from "./tokenHash";
import { wifiSetupPassword } from "./wifiSetup";

/**
 * Device credentials (plans/016 F1.2). A device token is bound to one
 * (project, device) UUID pair and carries only the `device` scope: it can open
 * that device's WebSocket and nothing else.
 *
 * Device tokens never expire (`expires_at` stays NULL): rotation and revocation
 * are the lifecycle. That keeps reflashed firmware working indefinitely without
 * a refresh flow the microcontroller cannot implement.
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

const DELETE_DEVICE_TOKENS = `DELETE FROM tokens
	 WHERE user_id = ?1 AND managed = 1
	   AND ((project_id = ?2 AND device_id = ?3) OR description = ?4)`;

const INSERT_DEVICE_TOKEN = `INSERT INTO tokens
	 (id, user_id, token_hash, last_four, created_at, description, managed, scope, project_id, device_id)
	 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 'device', ?7, ?8)`;

/** True while the exact token row still exists and is still bound to the device. */
export function isDeviceTokenActive(
	db: Database,
	tokenId: string,
	projectId: string,
	deviceId: string,
): boolean {
	const row = db
		.query(
			`SELECT 1 AS ok FROM tokens
			 WHERE id = ?1 AND project_id = ?2 AND device_id = ?3 AND scope LIKE '%device%'`,
		)
		.get(tokenId, projectId, deviceId);
	return row !== null;
}

/** Prepared (not yet persisted) credential material, so the caller can patch
 * an image before invalidating the previous token. */
export interface DeviceTokenMaterial {
	id: string;
	rawToken: string;
	tokenHash: string;
	lastFour: string;
	createdAt: number;
	description: string;
}

/** Generates the token value/hash without touching the database. */
export async function prepareDeviceToken(
	c: AppContext,
	projectId: string,
	deviceId: string,
): Promise<DeviceTokenMaterial> {
	const rawToken = crypto.randomUUID().replaceAll("-", "");
	const tokenHash = await hashToken(rawToken, c.env.config.apiTokenSecret);
	return {
		id: crypto.randomUUID(),
		rawToken,
		tokenHash,
		lastFour: rawToken.slice(-4),
		createdAt: Date.now(),
		description: deviceTokenDescription(projectId, deviceId),
	};
}

export interface IssuedDeviceToken {
	id: string;
	token: string;
	last_four: string;
	created_at: number;
	description: string;
	scopes: ["device"];
}

/**
 * Atomically revokes every previous device token and inserts the new one, so
 * there is never a window with two valid credentials (or none, if the insert
 * fails). The raw value is returned only here.
 */
export function commitDeviceTokenRotation(
	c: AppContext,
	userId: string,
	projectId: string,
	deviceId: string,
	material: DeviceTokenMaterial,
): IssuedDeviceToken {
	const db = c.get("qb").db;
	const rotate = db.transaction(() => {
		db.query(DELETE_DEVICE_TOKENS).run(
			userId,
			projectId,
			deviceId,
			material.description,
		);
		db.query(INSERT_DEVICE_TOKEN).run(
			material.id,
			userId,
			material.tokenHash,
			material.lastFour,
			material.createdAt,
			material.description,
			projectId,
			deviceId,
		);
		// The token itself is only stored as a hash, so derive this now.
		db.query("UPDATE devices SET wifi_setup_password = ?1 WHERE id = ?2").run(
			wifiSetupPassword(material.rawToken),
			deviceId,
		);
	});
	rotate();

	return {
		id: material.id,
		token: material.rawToken,
		last_four: material.lastFour,
		created_at: material.createdAt,
		description: material.description,
		scopes: ["device"],
	};
}

/** Revokes every device token for this (project, device), including legacy rows. */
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

/** Revokes the previous token and issues a fresh bound one (atomic). */
export async function rotateDeviceToken(
	c: AppContext,
	userId: string,
	projectId: string,
	deviceId: string,
): Promise<IssuedDeviceToken> {
	const material = await prepareDeviceToken(c, projectId, deviceId);
	return commitDeviceTokenRotation(c, userId, projectId, deviceId, material);
}
