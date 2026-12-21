import type { Database } from "bun:sqlite";

export interface OtaAttemptRow {
	id: number;
	device_id: string;
	target: string;
	build: number;
	nonce: string;
	manifest: string;
	signature: string;
	status: string;
	bytes_served: number;
	requests: number;
	result_code: string | null;
	created_at: number;
	updated_at: number;
}

export const ATTEMPT_TTL_MS = 15 * 60 * 1000;
export const MAX_DOWNLOAD_REQUESTS = 5;
/** Quiet period before an old-build handshake turns downloading/verifying into rolled_back. */
export const OTA_ROLLBACK_INFER_QUIET_MS = 10_000;

export function activeOtaAttempt(
	db: Database,
	deviceId: string,
): OtaAttemptRow | null {
	db.query(
		"UPDATE ota_attempts SET status = 'failed', result_code = 'timeout', updated_at = ?1 WHERE device_id = ?2 AND status IN ('offered','downloading','verifying') AND created_at < ?3",
	).run(Date.now(), deviceId, Date.now() - ATTEMPT_TTL_MS);
	return (
		(db
			.query(
				"SELECT * FROM ota_attempts WHERE device_id = ?1 AND status IN ('offered','downloading','verifying') ORDER BY id DESC LIMIT 1",
			)
			.get(deviceId) as OtaAttemptRow | null) ?? null
	);
}

/**
 * Latest rolled-back attempt for this device/build still inside its TTL.
 * Used to revive an attempt when the device later boots the target build and
 * asks for ota_commit (the protocol handshake carries build_seq, not the nonce).
 */
export function rolledBackOtaAttempt(
	db: Database,
	deviceId: string,
	build: number,
): OtaAttemptRow | null {
	const cutoff = Date.now() - ATTEMPT_TTL_MS;
	return (
		(db
			.query(
				"SELECT * FROM ota_attempts WHERE device_id = ?1 AND build = ?2 AND status = 'rolled_back' AND created_at >= ?3 ORDER BY id DESC LIMIT 1",
			)
			.get(deviceId, build, cutoff) as OtaAttemptRow | null) ?? null
	);
}

export function attemptByNonce(
	db: Database,
	deviceId: string,
	nonce: string,
): OtaAttemptRow | null {
	return (
		(db
			.query("SELECT * FROM ota_attempts WHERE device_id = ?1 AND nonce = ?2")
			.get(deviceId, nonce) as OtaAttemptRow | null) ?? null
	);
}

/**
 * Claims a download slot for an attempt. A device may retry after a dropped
 * connection while the attempt is still within its TTL, up to a small cap;
 * there is no second attempt while one is active.
 */
export function beginOtaDownload(
	db: Database,
	id: number,
): OtaAttemptRow | null {
	const result = db
		.query(
			"UPDATE ota_attempts SET status = 'downloading', requests = requests + 1, updated_at = ?1 WHERE id = ?2 AND status IN ('offered','downloading') AND requests < ?3",
		)
		.run(Date.now(), id, MAX_DOWNLOAD_REQUESTS);
	if (result.changes !== 1) return null;
	return db
		.query("SELECT * FROM ota_attempts WHERE id = ?1")
		.get(id) as OtaAttemptRow;
}

export function createOtaAttempt(
	db: Database,
	input: {
		deviceId: string;
		target: string;
		build: number;
		nonce: string;
		manifest: string;
		signature: string;
	},
): OtaAttemptRow {
	const now = Date.now();
	db.query(
		"INSERT INTO ota_attempts (device_id, target, build, nonce, manifest, signature, status, bytes_served, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'offered', 0, ?7, ?7)",
	).run(
		input.deviceId,
		input.target,
		input.build,
		input.nonce,
		input.manifest,
		input.signature,
		now,
	);
	return db
		.query("SELECT * FROM ota_attempts WHERE nonce = ?1")
		.get(input.nonce) as OtaAttemptRow;
}

export function markOtaAttempt(
	db: Database,
	id: number,
	status: string,
	extra: {
		bytes?: number;
		resultCode?: string | null;
		clearResultCode?: boolean;
	} = {},
): void {
	db.query(
		"UPDATE ota_attempts SET status = ?1, bytes_served = COALESCE(?2, bytes_served), result_code = CASE WHEN ?3 IS NOT NULL THEN ?3 WHEN ?4 = 1 THEN NULL ELSE result_code END, updated_at = ?5 WHERE id = ?6",
	).run(
		status,
		extra.bytes ?? null,
		extra.resultCode ?? null,
		extra.clearResultCode ? 1 : 0,
		Date.now(),
		id,
	);
}
