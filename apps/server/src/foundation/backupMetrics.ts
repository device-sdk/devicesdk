/**
 * Process-lifetime backup failure counter exported by Prometheus `/metrics`
 * (plans/022 I12). Kept separate from backup/service.ts so the metrics module
 * can read it without a circular import.
 */
let backupFailures = 0;

export function recordBackupFailure(): void {
	backupFailures += 1;
}

export function backupFailureCount(): number {
	return backupFailures;
}

/** Tests only: reset the counter between independent metric assertions. */
export function resetBackupFailureCount(): void {
	backupFailures = 0;
}
