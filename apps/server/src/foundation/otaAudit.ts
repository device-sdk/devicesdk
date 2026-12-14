import type { Database } from "bun:sqlite";

/** Append-only OTA audit trail (no private keys or token values). */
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
}

export function listOtaAudit(db: Database, limit = 50): unknown[] {
	return db
		.query(
			"SELECT id, action, user_id, project_id, device_id, detail, created_at FROM ota_audit_log ORDER BY id DESC LIMIT ?1",
		)
		.all(Math.min(Math.max(limit, 1), 200));
}
