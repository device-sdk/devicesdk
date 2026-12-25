import type { D1CompatDatabase } from "../db/d1Compat";
import type { FsBlobStore } from "../storage/fsBlobStore";
import type { tableDevices } from "../types";

/**
 * Prunes the oldest non-current script versions for a device when the version
 * count is at or above the limit. The last version that worked is kept too:
 * an automatic rollback goes back to it. Deletes from both D1 and R2.
 *
 * Returns the number of versions deleted.
 */
export async function pruneOldVersions(
	db: D1CompatDatabase,
	r2: FsBlobStore,
	device: tableDevices,
	userId: string,
	projectSlug: string,
	deviceSlug: string,
	maxVersions: number,
): Promise<number> {
	const countResult = await db
		.prepare("SELECT COUNT(*) as count FROM device_scripts WHERE device_id = ?")
		.bind(device.id)
		.first<{ count: number }>();

	const currentCount = countResult?.count ?? 0;
	if (currentCount < maxVersions) {
		return 0;
	}

	const toDelete = currentCount - maxVersions + 1;

	const staleVersions = await db
		.prepare(
			"SELECT id, version_id FROM device_scripts WHERE device_id = ? AND version_id != ? AND id NOT IN (SELECT id FROM device_scripts WHERE device_id = ? AND verified_at IS NOT NULL ORDER BY verified_at DESC LIMIT 1) ORDER BY created_at ASC LIMIT ?",
		)
		.bind(device.id, device.current_version_id ?? "", device.id, toDelete)
		.all<{ id: string; version_id: string }>();

	const rows = staleVersions.results ?? [];
	for (const row of rows) {
		// Delete the DB row first, then the blob: if the row DELETE fails, the
		// version still has its blob (getVersion keeps working). If the blob
		// delete fails after the row is gone, the orphaned blob is harmless.
		await db
			.prepare("DELETE FROM device_scripts WHERE id = ?")
			.bind(row.id)
			.run();
		await r2.delete(
			`${userId}/${projectSlug}/${deviceSlug}/${row.version_id}.js`,
		);
	}

	return rows.length;
}
