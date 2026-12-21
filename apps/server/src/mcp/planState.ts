/**
 * Compact state preconditions for OTA plans (plans/025).
 *
 * Plan tokens bind state by hash; hashing a whole growing list or live
 * progress counters would invalidate harmless plans (a new unrelated backup or
 * release, an OTA download advancing bytes_served). These helpers keep only
 * the fields that change whether or how the confirmed action can run.
 */

const ACTIVE_OTA_STATUSES = new Set(["offered", "downloading", "verifying"]);

/**
 * Latest OTA attempt for `devicesdk_device_ota`: identity (id/target/build)
 * and whether it is still in progress or a terminal state. Progress fields
 * (`status` offered->downloading->verifying, `bytes_served`, `updated_at`,
 * `requests`) are deliberately excluded.
 */
export function compactOtaAttemptState(result: unknown): {
	attempt: Record<string, unknown> | null;
} {
	const attempt = (result as { attempt?: unknown } | null | undefined)?.attempt;
	if (!attempt || typeof attempt !== "object" || Array.isArray(attempt)) {
		return { attempt: null };
	}
	const row = attempt as Record<string, unknown>;
	const status = typeof row.status === "string" ? row.status : null;
	return {
		attempt: {
			id: typeof row.id === "number" ? row.id : null,
			target: typeof row.target === "string" ? row.target : null,
			build: typeof row.build === "number" ? row.build : null,
			state:
				status === null
					? null
					: ACTIVE_OTA_STATUSES.has(status)
						? "in_progress"
						: status,
		},
	};
}

/**
 * State relevant to `devicesdk_ota_sign` for one target/build: the existing
 * manifest for that exact target+build (if any) and the highest signed build
 * for the same target (which the sign route uses for downgrade/jump limits).
 * Releases for other targets or other builds do not invalidate the plan and
 * the signed manifest fields included are only its immutable identity fields.
 */
export function compactOtaReleaseState(
	result: unknown,
	target: string,
	build: number,
): Record<string, unknown> {
	const items = (result as { items?: unknown } | null | undefined)?.items;
	if (!Array.isArray(items)) {
		return { max_build_for_target: null, existing_for_build: [] };
	}
	let maxBuild: number | null = null;
	const existingForBuild: Record<string, unknown>[] = [];
	for (const raw of items) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
		const item = raw as Record<string, unknown>;
		if (item.target !== target) continue;
		if (typeof item.build === "number") {
			maxBuild =
				maxBuild === null ? item.build : Math.max(maxBuild, item.build);
		}
		if (item.build === build) {
			existingForBuild.push({
				id: item.id ?? null,
				target: item.target ?? null,
				build: item.build ?? null,
				min_build: item.min_build ?? null,
				key_id: item.key_id ?? null,
				sha256: item.sha256 ?? null,
				size: item.size ?? null,
			});
		}
	}
	return {
		max_build_for_target: maxBuild,
		existing_for_build: existingForBuild,
	};
}
