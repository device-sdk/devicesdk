import { readFileSync } from "node:fs";

/** Copies of the daily backup in S3 or a compatible service. */
export interface S3CopyConfig {
	bucket: string;
	/** Null means AWS; R2, MinIO, B2 and others need their URL. */
	endpoint: string | null;
	region: string | null;
	accessKeyId: string;
	secretAccessKey: string;
	/** Folder inside the bucket, with a trailing slash, or empty. */
	prefix: string;
}

export interface DailyBackupConfig {
	enabled: boolean;
	/** Hour of the day (0-23) in the server's time zone. */
	hour: number;
	/** Days kept, here and in each copy. 0 keeps everything. */
	keep: number;
	/** Null: the server creates one in DATA_DIR/.backup-passphrase. */
	passphrase: string | null;
	copyDir: string | null;
	s3: S3CopyConfig | null;
}

const DEFAULT_HOUR = 3;
const DEFAULT_KEEP = 7;
/**
 * scrypt already makes a short passphrase expensive to guess, but a backup
 * that leaves the host should not be protected by "1234".
 */
export const MIN_PASSPHRASE_LENGTH = 12;

function text(value: string | undefined): string | null {
	return value?.trim() || null;
}

function integer(
	raw: string | undefined,
	fallback: number,
	name: string,
	max: number,
): number {
	const value = text(raw) === null ? fallback : Number(raw);
	if (!Number.isInteger(value) || value < 0 || value > max) {
		throw new Error(`Invalid ${name} "${raw}": expected an integer 0..${max}`);
	}
	return value;
}

function parsePassphrase(
	env: Record<string, string | undefined>,
): string | null {
	let passphrase = env.BACKUP_PASSPHRASE || null;
	const file = text(env.BACKUP_PASSPHRASE_FILE);
	if (!passphrase && file) {
		try {
			passphrase = readFileSync(file, "utf-8").replace(/\r?\n$/, "");
		} catch (error) {
			throw new Error(
				`Invalid BACKUP_PASSPHRASE_FILE "${file}": ${(error as Error).message}`,
			);
		}
	}
	if (passphrase !== null && passphrase.length < MIN_PASSPHRASE_LENGTH) {
		throw new Error(
			`Invalid BACKUP_PASSPHRASE: it needs at least ${MIN_PASSPHRASE_LENGTH} characters`,
		);
	}
	return passphrase;
}

function parseS3(env: Record<string, string | undefined>): S3CopyConfig | null {
	const bucket = text(env.BACKUP_S3_BUCKET);
	if (!bucket) return null;
	const accessKeyId = text(env.BACKUP_S3_ACCESS_KEY_ID);
	const secretAccessKey = text(env.BACKUP_S3_SECRET_ACCESS_KEY);
	if (!accessKeyId || !secretAccessKey) {
		throw new Error(
			"BACKUP_S3_BUCKET needs BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY",
		);
	}
	const endpoint = text(env.BACKUP_S3_ENDPOINT);
	if (endpoint && !/^https?:\/\/[^/]+/.test(endpoint)) {
		throw new Error("Invalid BACKUP_S3_ENDPOINT: expected an http(s) URL");
	}
	const prefix = (text(env.BACKUP_S3_PREFIX) ?? "").replace(/^\/+|\/+$/g, "");
	return {
		bucket,
		endpoint,
		region: text(env.BACKUP_S3_REGION),
		accessKeyId,
		secretAccessKey,
		prefix: prefix ? `${prefix}/` : "",
	};
}

export function parseDailyBackupConfig(
	env: Record<string, string | undefined>,
): DailyBackupConfig {
	const enabled = !["0", "false", "no", "off"].includes(
		(env.BACKUP_DAILY ?? "").toLowerCase(),
	);
	const passphrase = parsePassphrase(env);
	const copyDir = text(env.BACKUP_COPY_DIR);
	const s3 = parseS3(env);
	if ((copyDir || s3) && !passphrase) {
		// The generated passphrase is lost with the disk that the copy is for.
		throw new Error(
			"BACKUP_COPY_DIR and BACKUP_S3_BUCKET need BACKUP_PASSPHRASE or BACKUP_PASSPHRASE_FILE: keep that passphrase outside this machine, a copy cannot be opened without it",
		);
	}
	return {
		enabled,
		hour: integer(env.BACKUP_HOUR, DEFAULT_HOUR, "BACKUP_HOUR", 23),
		keep: integer(
			env.BACKUP_KEEP_DAILY,
			DEFAULT_KEEP,
			"BACKUP_KEEP_DAILY",
			3650,
		),
		passphrase,
		copyDir,
		s3,
	};
}
