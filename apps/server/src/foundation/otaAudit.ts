import type { Database } from "bun:sqlite";

export const OTA_AUDIT_RETENTION = 10_000;

/** Append-only OTA audit trail (no private keys or token values). */
let auditInserts = 0;

export function pruneOtaAudit(db: Database): void {
	db.query(
		"DELETE FROM ota_audit_log WHERE id <= (SELECT id FROM ota_audit_log ORDER BY id DESC LIMIT 1 OFFSET ?1)",
	).run(OTA_AUDIT_RETENTION);
}

export function recordOtaAudit(
	db: Database,
	action: string,
	actor: {
		userId?: string | null;
		projectId?: string | null;
		deviceId?: string | null;
	},
	detail: Record<string, unknown> = {},
): void {
	db.query(
		"INSERT INTO ota_audit_log (action, user_id, project_id, device_id, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
	).run(
		action,
		actor.userId ?? null,
		actor.projectId ?? null,
		actor.deviceId ?? null,
		JSON.stringify(detail),
		Date.now(),
	);
	// Keep the table bounded; documented in migration 0040. Prune every 100
	// inserts instead of paying for a delete on every OTA action.
	auditInserts++;
	if (auditInserts % 100 === 0) pruneOtaAudit(db);
}

export function listOtaAudit(db: Database, limit = 50): unknown[] {
	return db
		.query(
			"SELECT id, action, user_id, project_id, device_id, detail, created_at FROM ota_audit_log ORDER BY id DESC LIMIT ?1",
		)
		.all(Math.min(Math.max(limit, 1), 200));
}
