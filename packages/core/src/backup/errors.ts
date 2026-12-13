/**
 * Stable error codes for the backup archive format (plans/016 F6.1).
 *
 * The server, the CLI (`devicesdk backup verify`) and the offline restore
 * command all share this module, so a failure is reported with the same code
 * everywhere. Codes are part of the public contract: the REST API and the CLI
 * JSON envelope surface them verbatim and scripts switch on them.
 */
export type BackupErrorCode =
	/** Not a DeviceSDK backup (bad magic, not gzip, missing manifest). */
	| "invalid_format"
	/** Archive written by a newer DeviceSDK than this binary understands. */
	| "unsupported_format_version"
	/** A path inside the archive would escape its destination (zip-slip). */
	| "unsafe_path"
	/** Symlink/hardlink/device/fifo or a GNU extension header we never write. */
	| "unsupported_entry_type"
	/** Truncated block, bad tar checksum, broken gzip stream. */
	| "corrupt_archive"
	/** Per-file sha256 or size does not match the manifest. */
	| "checksum_mismatch"
	/** Archive entries and manifest disagree (missing, extra, duplicated). */
	| "manifest_mismatch"
	/** The manifest checksum over its own entry list does not match. */
	| "manifest_checksum_mismatch"
	/** Encrypted archive opened without a passphrase. */
	| "passphrase_required"
	/** AES-256-GCM authentication failed: wrong passphrase or tampering. */
	| "passphrase_failed"
	/** Archive schema is newer than this server's migrations (restore only). */
	| "schema_too_new"
	/** `PRAGMA integrity_check` failed on the extracted database. */
	| "integrity_check_failed"
	/** Restore refused because a server process still holds DATA_DIR. */
	| "server_running"
	/** Restore refused to overwrite existing data without `--force`. */
	| "force_required";

export class BackupError extends Error {
	readonly code: BackupErrorCode;
	readonly details: Record<string, unknown> | undefined;

	constructor(
		code: BackupErrorCode,
		message: string,
		details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "BackupError";
		this.code = code;
		this.details = details;
	}
}

export function isBackupError(error: unknown): error is BackupError {
	return error instanceof BackupError;
}
