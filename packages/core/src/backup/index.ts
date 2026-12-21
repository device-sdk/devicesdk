/**
 * Backup archive format shared by the server (`POST /v1/admin/backup` and the
 * offline restore command) and the CLI (`devicesdk backup verify`).
 *
 * See format.ts for the manifest, tar.ts for the ustar subset and container.ts
 * for the optional AES-256-GCM envelope. Nothing here talks to the database:
 * the server owns snapshotting (`VACUUM INTO`) and the on-disk layout.
 */

export {
	ARCHIVE_MAGIC,
	type ArchiveFile,
	CONTAINER_HEADER_BYTES,
	collectEntry,
	commitArchiveFile,
	GCM_TAG_BYTES,
	type OpenArchiveOptions,
	type OpenArchiveResult,
	openBackupArchive,
	readBackupManifest,
	type VerifyArchiveOptions,
	type VerifyArchiveResult,
	verifyBackupArchive,
	type WriteArchiveOptions,
	type WriteArchiveResult,
	writeBackupArchive,
} from "./container.js";
export {
	BackupError,
	type BackupErrorCode,
	isBackupError,
} from "./errors.js";
export {
	assertSafeArchivePath,
	BACKUP_COUNTED_TABLES,
	BACKUP_FORMAT,
	BACKUP_FORMAT_VERSION,
	BACKUP_SECRET_FILES,
	type BackupEntry,
	type BackupEntryKind,
	type BackupManifest,
	type BackupSchemaInfo,
	checkBackupManifestForRestore,
	dataDirRelativePath,
	entriesChecksum,
	kindForArchivePath,
	MANIFEST_PATH,
	MAX_ARCHIVE_PATH_LENGTH,
	MAX_BACKUP_BYTES,
	MAX_BACKUP_FILES,
	MAX_ENTRY_BYTES,
	MAX_MANIFEST_BYTES,
	parseBackupManifest,
	serializeBackupManifest,
} from "./format.js";
export {
	createSha256,
	sha256File,
	sha256Hex,
} from "./hash.js";
export {
	encodeTarHeader,
	readTar,
	type TarEntry,
	type TarHeader,
	type TarSink,
	TarWriter,
} from "./tar.js";
