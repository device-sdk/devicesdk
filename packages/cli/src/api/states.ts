import { request } from "./shared.js";

// Persisted entity state (plans/014). `emitState` values are stored per
// (device, entity) as last-known values plus a bounded history.
export interface EntityStateRow {
	entity_id: string;
	value: unknown;
	source: string;
	updated_at?: number;
	created_at?: number;
}

/** Last-known value per entity, ordered by entity id. */
export async function getDeviceState(
	token: string,
	projectId: string,
	deviceId: string,
): Promise<{ states: EntityStateRow[] }> {
	return request<{ states: EntityStateRow[] }>(
		`/v1/projects/${projectId}/devices/${deviceId}/state`,
		{ method: "GET" },
		token,
	);
}

/** One entity's history, ascending by time. */
export async function getDeviceStateHistory(
	token: string,
	projectId: string,
	deviceId: string,
	entityId: string,
	opts?: { since?: number; until?: number; limit?: number; cursor?: string },
): Promise<{ states: EntityStateRow[]; next_cursor: string | null }> {
	const params = new URLSearchParams();
	if (opts?.since != null) params.set("since", String(opts.since));
	if (opts?.until != null) params.set("until", String(opts.until));
	if (opts?.limit != null) params.set("limit", String(opts.limit));
	if (opts?.cursor) params.set("cursor", opts.cursor);
	const qs = params.toString();
	return request<{ states: EntityStateRow[]; next_cursor: string | null }>(
		`/v1/projects/${projectId}/devices/${deviceId}/state/${encodeURIComponent(entityId)}${qs ? `?${qs}` : ""}`,
		{ method: "GET" },
		token,
	);
}
