import {
	chmod,
	copyFile,
	readdir,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { DailyBackupConfig, S3CopyConfig } from "./dailyConfig";
import { DAILY_ID_PREFIX, expiredDailyBackups } from "./service";

const SUFFIX = ".tar.gz";
export const COPY_TIMEOUT_MS = 60 * 60_000;

/** A place outside DATA_DIR that receives every daily backup. */
export interface BackupCopy {
	target: "folder" | "s3";
	/** Rejects when the copy is not complete. */
	send(archivePath: string, id: string): Promise<void>;
	/** Deletes the days beyond the limit. */
	prune(keep: number): Promise<void>;
}

function idsOf(names: string[]): string[] {
	return names
		.filter((name) => name.endsWith(SUFFIX))
		.map((name) => name.slice(0, -SUFFIX.length));
}

function folderCopy(dir: string): BackupCopy {
	return {
		target: "folder",
		async send(archivePath, id) {
			// Never created here: a missing folder usually is a disk that is not
			// mounted, and the copy would land on the disk it protects from.
			const info = await stat(dir).catch(() => null);
			if (!info?.isDirectory()) throw new Error(`${dir} is not a folder`);
			const temporary = join(dir, `.tmp-${id}`);
			try {
				await copyFile(archivePath, temporary);
				// Some network shares and FAT disks have no permissions to set.
				await chmod(temporary, 0o600).catch(() => {});
				await rename(temporary, join(dir, `${id}${SUFFIX}`));
			} finally {
				await rm(temporary, { force: true });
			}
		},
		async prune(keep) {
			for (const id of expiredDailyBackups(idsOf(await readdir(dir)), keep)) {
				await rm(join(dir, `${id}${SUFFIX}`), { force: true });
			}
		},
	};
}

function s3Copy(config: S3CopyConfig): BackupCopy {
	const client = new Bun.S3Client({
		bucket: config.bucket,
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		...(config.endpoint ? { endpoint: config.endpoint } : {}),
		...(config.region ? { region: config.region } : {}),
	});
	// Signed URLs instead of client.write() and client.delete(): in Bun 1.3 those
	// fail with ConnectionClosed when the answer is empty and closes the connection.
	const request = async (method: "PUT" | "DELETE", id: string, body?: Blob) => {
		const url = client.presign(`${config.prefix}${id}${SUFFIX}`, {
			method,
			expiresIn: COPY_TIMEOUT_MS / 1000,
		});
		const response = await fetch(url, {
			method,
			body,
			redirect: "manual",
			signal: AbortSignal.timeout(COPY_TIMEOUT_MS),
		});
		const answer = await response.text();
		if (!response.ok) {
			const code = /<Code>([^<]+)<\/Code>/.exec(answer)?.[1];
			throw new Error(`HTTP ${response.status}${code ? ` ${code}` : ""}`);
		}
	};
	return {
		target: "s3",
		async send(archivePath, id) {
			const archive = Bun.file(archivePath);
			await request("PUT", id, archive);
			const stored = await client.size(`${config.prefix}${id}${SUFFIX}`);
			if (stored !== archive.size) {
				throw new Error(
					`The object has ${stored} bytes instead of ${archive.size}`,
				);
			}
		},
		async prune(keep) {
			const list = await client.list({
				prefix: `${config.prefix}${DAILY_ID_PREFIX}-`,
				maxKeys: 1000,
			});
			const names = (list.contents ?? []).map(({ key }) =>
				key.slice(config.prefix.length),
			);
			for (const id of expiredDailyBackups(idsOf(names), keep)) {
				await request("DELETE", id);
			}
		},
	};
}

export function backupCopies(config: DailyBackupConfig): BackupCopy[] {
	return [
		...(config.copyDir ? [folderCopy(config.copyDir)] : []),
		...(config.s3 ? [s3Copy(config.s3)] : []),
	];
}

/** Writes a new file that only this user can read. */
export async function writePrivateFile(
	path: string,
	content: string,
): Promise<void> {
	const temporary = `${path}.tmp`;
	await writeFile(temporary, content, { mode: 0o600 });
	await rename(temporary, path);
}
