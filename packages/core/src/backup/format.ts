import { BackupError } from "./errors.js";
import { sha256Hex } from "./hash.js";

/**
 * On-disk backup format, version 1 (plans/016 F6.1).
 *
 * A backup is a single gzip-compressed tar (optionally AES-256-GCM encrypted,
 * see container.ts) whose first entry is `manifest.json` and whose remaining
 * entries are the server state:
 *
 * - `data/devicesdk.sqlite` - a point-in-time snapshot produced with
 *   `VACUUM INTO` (never a copy of the live file or its WAL);
 * - `data/.api-token-secret` - HMAC key for every hashed token/session, so the
 *   restored server keeps existing credentials valid;
 * - `data/.ota-signing-key*`, `data/tls/*` - OTA signing keys and TLS material,
 *   included when present so the format does not have to change again;
 * - `scripts/{userId}/{projectId}/{deviceId}/{versionId}.js` - deployed
 *   scripts;
 * - `firmwares/` is deliberately NOT included: it is a release cache that the
 *   server re-downloads at boot.
 *
 * Every entry carries its size and SHA-256, and the manifest carries a checksum
 * over its own entry list, so a restore can prove it read exactly what was
 * written. Unknown top-level paths are rejected: a future addition is a format
 * version bump, not a silent extra file.
 */

export const BACKUP_FORMAT = "devicesdk-backup";
export const BACKUP_FORMAT_VERSION = 1;

/**
 * Server-secret files carried under `data/` when present. `.api-token-secret`
 * also derives the secret env-var encryption key; `.ota-signing-key*` carries
 * the active/standby OTA signing identity and the standby-export marker.
 */
export const BACKUP_SECRET_FILES = [
	".api-token-secret",
	".ota-signing-key",
	".ota-signing-key.pub",
	".ota-signing-key.standby",
	".ota-signing-key.standby.pub",
	".ota-signing-key.standby.exported",
] as const;

export const MANIFEST_PATH = "manifest.json";
export const DATA_PREFIX = "data/";
export const SCRIPTS_PREFIX = "scripts/";

const SECRET_ARCHIVE_PATHS = new Set<string>(
	BACKUP_SECRET_FILES.map((name) => `${DATA_PREFIX}${name}`),
);

/** Upper bound for the manifest entry (it is buffered to be parsed). */
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
/** Upper bound for any single archive entry (2 GiB). */
export const MAX_ENTRY_BYTES = 2 * 1024 * 1024 * 1024;
/** Longest path we ever write; also the ustar name limit. */
export const MAX_ARCHIVE_PATH_LENGTH = 255;
/**
 * Whole-archive bounds. They keep a hostile manifest from making a restore
 * loop over millions of entries or extract an unreasonable amount of data
 * before the free-space check can act.
 */
export const MAX_BACKUP_FILES = 100_000;
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024 * 1024; // 64 GiB

export type BackupEntryKind = "sqlite" | "script" | "secret";

export interface BackupEntry {
	/** Archive-relative path, always `/` separated. */
	path: string;
	kind: BackupEntryKind;
	size: number;
	sha256: string;
	/** POSIX mode the restore should apply (always 0600 for data files). */
	mode: number;
}

export interface BackupSchemaInfo {
	/** Last migration applied in the snapshot (`0039_...sql`), null when empty. */
	latest_migration: string | null;
	applied_count: number;
}

export interface BackupManifest {
	format: typeof BACKUP_FORMAT;
	format_version: number;
	created_at: string;
	created_at_ms: number;
	/** Free-form note supplied by the operator (never contains secrets). */
	note: string | null;
	tool: { name: string; version: string };
	schema: BackupSchemaInfo;
	encryption: { enabled: boolean };
	/** Row counts per backed-up table, for the restore verification report. */
	counts: Record<string, number>;
	totals: { files: number; bytes: number };
	entries: BackupEntry[];
	/** SHA-256 over `entries` (see entriesChecksum). */
	entries_sha256: string;
	/**
	 * Files that existed in the snapshot's database but could not be read
	 * (e.g. a script purged while the backup ran). Recorded instead of
	 * silently producing an archive with a dangling version reference.
	 */
	missing_files?: string[];
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const KNOWN_KINDS = new Set<string>(["sqlite", "script", "secret"]);

/** Tables whose row counts go into the manifest (only those that exist). */
export const BACKUP_COUNTED_TABLES = [
	"user",
	"user_sessions",
	"projects",
	"devices",
	"device_scripts",
	"project_env_vars",
	"tokens",
	"device_kv",
	"device_entity_configs",
	"oauth_clients",
] as const;

/**
 * Rejects anything that could escape the extraction root: absolute paths,
 * Windows drive/UNC paths, backslashes, NUL bytes, `.`/`..` segments and
 * characters outside `[A-Za-z0-9._-]`.
 */
export function assertSafeArchivePath(path: string): void {
	const fail = (reason: string): never => {
		throw new BackupError(
			"unsafe_path",
			`Unsafe path in backup archive: ${JSON.stringify(path)} (${reason})`,
			{ path, reason },
		);
	};
	if (!path || path.length > MAX_ARCHIVE_PATH_LENGTH) fail("bad length");
	if (path.startsWith("/")) fail("absolute path");
	if (path.includes("\\")) fail("backslash");
	if (path.includes("\0")) fail("NUL byte");
	if (/^[A-Za-z]:/.test(path)) fail("drive letter");
	for (const segment of path.split("/")) {
		if (segment === "" || segment === "." || segment === "..") {
			fail("empty or dot segment");
		}
		if (!SEGMENT.test(segment)) fail("unsupported character");
	}
}

/**
 * Maps an archive path to its backup kind, or null when the archive must not
 * contain it. This is the allow-list the writer and the restore share: an
 * unexpected file is a format error, not a file to restore.
 */
export function kindForArchivePath(path: string): BackupEntryKind | null {
	if (path === `${DATA_PREFIX}devicesdk.sqlite`) return "sqlite";
	if (SECRET_ARCHIVE_PATHS.has(path) || path.startsWith(`${DATA_PREFIX}tls/`)) {
		return "secret";
	}
	if (path.startsWith(SCRIPTS_PREFIX) && path.endsWith(".js")) {
		const segments = path.slice(SCRIPTS_PREFIX.length).split("/");
		// {userId}/{projectId}/{deviceId}/{versionId}.js
		return segments.length === 4 ? "script" : null;
	}
	return null;
}

/** Destination of an archive path, relative to DATA_DIR. */
export function dataDirRelativePath(path: string): string {
	if (path.startsWith(DATA_PREFIX)) {
		return path.slice(DATA_PREFIX.length);
	}
	if (path.startsWith(SCRIPTS_PREFIX)) {
		return `scripts/${path.slice(SCRIPTS_PREFIX.length)}`;
	}
	throw new BackupError("invalid_format", `Unknown backup entry: ${path}`, {
		path,
	});
}

/**
 * SHA-256 over the sorted `path\tsize\tsha256\n` lines of the entry list. It
 * lets a verifier detect a manifest whose entries were edited even when each
 * file still hashes to something.
 */
export function entriesChecksum(entries: readonly BackupEntry[]): string {
	const lines = [...entries]
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
		.map((entry) => `${entry.path}\t${entry.size}\t${entry.sha256}\n`)
		.join("");
	return sha256Hex(lines);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new BackupError(
			"invalid_format",
			`Backup manifest ${what} is not an object`,
		);
	}
	return value as Record<string, unknown>;
}

function asInt(value: unknown, what: string): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		throw new BackupError(
			"invalid_format",
			`Backup manifest ${what} is not a non-negative integer`,
		);
	}
	return value;
}

function asString(value: unknown, what: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new BackupError(
			"invalid_format",
			`Backup manifest ${what} is not a non-empty string`,
		);
	}
	return value;
}

/**
 * Strict parser for `manifest.json`. Throws a BackupError (never returns a
 * partially validated object) so callers can map one error taxonomy to HTTP,
 * CLI and restore output.
 */
export function parseBackupManifest(value: unknown): BackupManifest {
	const root = asRecord(value, "root");
	if (root.format !== BACKUP_FORMAT) {
		throw new BackupError(
			"invalid_format",
			`Not a DeviceSDK backup (format: ${JSON.stringify(root.format)})`,
		);
	}
	const formatVersion = asInt(root.format_version, "format_version");
	if (formatVersion < 1) {
		throw new BackupError(
			"invalid_format",
			`Invalid backup format_version ${formatVersion}`,
		);
	}
	if (formatVersion > BACKUP_FORMAT_VERSION) {
		throw new BackupError(
			"unsupported_format_version",
			`Backup format v${formatVersion} is newer than this DeviceSDK supports (v${BACKUP_FORMAT_VERSION}). Upgrade the server before restoring it.`,
			{ format_version: formatVersion, supported: BACKUP_FORMAT_VERSION },
		);
	}

	const tool = asRecord(root.tool, "tool");
	const schema = asRecord(root.schema, "schema");
	const encryption = asRecord(root.encryption, "encryption");
	const totals = asRecord(root.totals, "totals");
	const rawEntries = root.entries;
	if (!Array.isArray(rawEntries)) {
		throw new BackupError(
			"invalid_format",
			"Backup manifest entries is not an array",
		);
	}

	const entries: BackupEntry[] = [];
	const seen = new Set<string>();
	for (const [index, raw] of rawEntries.entries()) {
		const entry = asRecord(raw, `entries[${index}]`);
		const path = asString(entry.path, `entries[${index}].path`);
		assertSafeArchivePath(path);
		const kind = asString(entry.kind, `entries[${index}].kind`);
		if (!KNOWN_KINDS.has(kind)) {
			throw new BackupError(
				"invalid_format",
				`Backup manifest entries[${index}].kind is unknown: ${kind}`,
			);
		}
		const expectedKind = kindForArchivePath(path);
		if (!expectedKind) {
			throw new BackupError(
				"invalid_format",
				`Backup archive contains an entry this server does not restore: ${path}`,
				{ path },
			);
		}
		if (expectedKind !== kind) {
			throw new BackupError(
				"invalid_format",
				`Backup manifest entry kind mismatch for ${path}: ${kind}`,
				{ path, kind, expected: expectedKind },
			);
		}
		const sha256 = asString(entry.sha256, `entries[${index}].sha256`);
		if (!SHA256_HEX.test(sha256)) {
			throw new BackupError(
				"invalid_format",
				`Backup manifest entries[${index}].sha256 is not a hex SHA-256`,
			);
		}
		if (seen.has(path)) {
			throw new BackupError(
				"manifest_mismatch",
				`Duplicate backup entry: ${path}`,
				{
					path,
				},
			);
		}
		seen.add(path);
		entries.push({
			path,
			kind: expectedKind,
			size: asInt(entry.size, `entries[${index}].size`),
			sha256,
			mode: asInt(entry.mode, `entries[${index}].mode`),
		});
	}

	const files = asInt(totals.files, "totals.files");
	const bytes = asInt(totals.bytes, "totals.bytes");
	if (entries.length > MAX_BACKUP_FILES) {
		throw new BackupError(
			"invalid_format",
			`Backup has ${entries.length} files, above the ${MAX_BACKUP_FILES}-file limit`,
		);
	}
	if (bytes > MAX_BACKUP_BYTES) {
		throw new BackupError(
			"invalid_format",
			`Backup is ${bytes} bytes, above the ${MAX_BACKUP_BYTES}-byte limit`,
		);
	}
	if (files !== entries.length) {
		throw new BackupError(
			"manifest_mismatch",
			`Backup manifest claims ${files} files but lists ${entries.length}`,
		);
	}
	const sum = entries.reduce((total, entry) => total + entry.size, 0);
	if (sum !== bytes) {
		throw new BackupError(
			"manifest_mismatch",
			`Backup manifest claims ${bytes} bytes but entries total ${sum}`,
		);
	}

	const entriesSha256 = asString(root.entries_sha256, "entries_sha256");
	if (!SHA256_HEX.test(entriesSha256)) {
		throw new BackupError(
			"invalid_format",
			"Backup manifest entries_sha256 is not a hex SHA-256",
		);
	}
	const computed = entriesChecksum(entries);
	if (computed !== entriesSha256) {
		throw new BackupError(
			"manifest_checksum_mismatch",
			"Backup manifest entry list does not match its own checksum",
			{ expected: entriesSha256, computed },
		);
	}

	const countsRaw = asRecord(root.counts, "counts");
	const counts: Record<string, number> = {};
	for (const [table, value] of Object.entries(countsRaw)) {
		counts[table] = asInt(value, `counts.${table}`);
	}

	const rawMissing = root.missing_files;
	let missingFiles: string[] | undefined;
	if (rawMissing !== undefined) {
		if (!Array.isArray(rawMissing)) {
			throw new BackupError(
				"invalid_format",
				"Backup manifest missing_files is not an array",
			);
		}
		missingFiles = rawMissing.map((value) => {
			const path = asString(value, "missing_files[]");
			assertSafeArchivePath(path);
			return path;
		});
	}

	const latestMigration = schema.latest_migration ?? null;
	if (latestMigration !== null && typeof latestMigration !== "string") {
		throw new BackupError(
			"invalid_format",
			"Backup manifest schema.latest_migration must be a string or null",
		);
	}

	return {
		format: BACKUP_FORMAT,
		format_version: formatVersion,
		created_at: asString(root.created_at, "created_at"),
		created_at_ms: asInt(root.created_at_ms, "created_at_ms"),
		note: typeof root.note === "string" && root.note ? root.note : null,
		tool: {
			name: asString(tool.name, "tool.name"),
			version: asString(tool.version, "tool.version"),
		},
		schema: {
			latest_migration: latestMigration,
			applied_count: asInt(schema.applied_count, "schema.applied_count"),
		},
		encryption: { enabled: encryption.enabled === true },
		counts,
		totals: { files, bytes },
		entries,
		entries_sha256: entriesSha256,
		...(missingFiles ? { missing_files: missingFiles } : {}),
	};
}

/** Serializes a manifest deterministically (the writer only emits this shape). */
export function serializeBackupManifest(manifest: BackupManifest): string {
	return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Restore-time guard: this server can only forward-migrate an *older*
 * database. If the archive's last migration is not one of the migrations this
 * binary ships, the archive came from a newer (or different) server and must
 * not be restored here.
 */
export function checkBackupManifestForRestore(
	manifest: BackupManifest,
	migrations: readonly string[],
): void {
	const known = new Set(migrations);
	if (manifest.schema.applied_count > migrations.length) {
		throw new BackupError(
			"schema_too_new",
			`Backup has ${manifest.schema.applied_count} migrations; this server ships ${migrations.length}. Upgrade the server before restoring.`,
			{
				backup_migrations: manifest.schema.applied_count,
				server_migrations: migrations.length,
			},
		);
	}
	const latest = manifest.schema.latest_migration;
	if (latest && !known.has(latest)) {
		throw new BackupError(
			"schema_too_new",
			`Backup was taken at migration ${latest}, which this server does not ship. Upgrade the server before restoring.`,
			{ latest_migration: latest },
		);
	}
}
