import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	DeviceSDKApiError,
	fetchWithNetworkErrors,
	getApiUrl,
	parseErrorBody,
	request,
} from "./shared.js";

/**
 * Backup API client (plans/016 F6.1). Mirrors the server's `/v1/admin/*`
 * routes; every call needs an `admin` token.
 */
export interface BackupMetadata {
	id: string;
	file: string;
	size: number;
	sha256: string;
	created_at: string;
	created_at_ms: number;
	encrypted: boolean;
	format_version: number;
	note: string | null;
	schema: { latest_migration: string | null; applied_count: number };
	counts: Record<string, number>;
	totals: { files: number; bytes: number };
	missing_files?: string[];
}

export interface BackupList {
	items: BackupMetadata[];
	count: number;
	keep: number;
	keep_pre_restore?: number;
	/** Absent on servers older than the daily backup. */
	daily?: DailyBackupStatus;
}

export interface DailyBackupStatus {
	enabled: boolean;
	hour: number;
	keep: number;
	running: boolean;
	own_passphrase: boolean;
	last_backup_id: string | null;
	last_success_at: string | null;
	next_at: string | null;
	error: string | null;
	copies: {
		target: "folder" | "s3";
		backup_id: string | null;
		at: string | null;
		error: string | null;
	}[];
}

export async function runDailyBackup(
	token: string,
): Promise<DailyBackupStatus> {
	const result = await request<{ daily: DailyBackupStatus }>(
		"/v1/admin/backup/daily",
		{ method: "POST" },
		token,
	);
	return result.daily;
}

export async function createBackup(
	token: string,
	options: { passphrase?: string; note?: string } = {},
): Promise<BackupMetadata> {
	const body: Record<string, unknown> = {};
	if (options.passphrase) body.passphrase = options.passphrase;
	if (options.note) body.note = options.note;
	const result = await request<{ backup: BackupMetadata }>(
		"/v1/admin/backup",
		{ method: "POST", body: JSON.stringify(body) },
		token,
	);
	return result.backup;
}

export async function listBackups(token: string): Promise<BackupList> {
	return request<BackupList>("/v1/admin/backups", { method: "GET" }, token);
}

export interface DownloadResult {
	path: string;
	size: number;
	/** SHA-256 of the bytes written, verified against X-Backup-Sha256. */
	sha256: string;
}

/**
 * Streams an archive to `outPath` (or stdout for `-`). The body is never
 * buffered in memory: the CLI writes chunks as they arrive, hashing them, and
 * compares the result with the server's `X-Backup-Sha256` header.
 */
export async function downloadBackup(
	token: string,
	id: string,
	outPath: string,
): Promise<DownloadResult> {
	const url = `${await getApiUrl()}/v1/admin/backups/${encodeURIComponent(id)}`;
	const res = await fetchWithNetworkErrors(url, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!res.ok) {
		const data: unknown = await res.json().catch(() => null);
		const parsed = parseErrorBody(data);
		throw new DeviceSDKApiError(
			parsed.message ?? `Download failed with HTTP ${res.status}`,
			res.status,
			parsed.code,
			parsed.docs,
			data,
			parsed.hint,
		);
	}
	if (!res.body) throw new Error("The server returned an empty response body");

	const hash = createHash("sha256");
	let bytes = 0;
	const meter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			bytes += chunk.byteLength;
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	// For stdout, write through a wrapper: ending process.stdout would break
	// the JSON envelope the command prints afterwards.
	const sink =
		outPath === "-"
			? new Writable({
					write(chunk, _encoding, callback) {
						process.stdout.write(chunk, callback);
					},
				})
			: createWriteStream(outPath, { mode: 0o600 });
	await pipeline(Readable.fromWeb(res.body as never), meter, sink);

	const digest = hash.digest("hex");
	const expected = res.headers.get("x-backup-sha256");
	if (expected && expected !== digest) {
		throw new Error(
			`Downloaded archive SHA-256 (${digest}) does not match the server's (${expected}); the transfer was corrupted.`,
		);
	}
	if (outPath !== "-") {
		const info = await stat(outPath);
		return { path: outPath, size: info.size || bytes, sha256: digest };
	}
	return { path: "-", size: bytes, sha256: digest };
}
