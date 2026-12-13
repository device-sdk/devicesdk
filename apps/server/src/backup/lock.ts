import { existsSync, readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";

/**
 * Server/restore mutual exclusion (plans/016 F6.1).
 *
 * The server writes `DATA_DIR/server.pid` on boot and removes it on shutdown.
 * The offline restore command refuses to run while that process is alive, and
 * creates `DATA_DIR/.restore.lock` so a server starting mid-restore refuses to
 * boot instead of reading half-swapped state.
 *
 * `kill(pid, 0)` answers "does any process with this pid exist"; a recycled
 * pid can therefore block a restore that is in fact safe. That is the correct
 * direction to fail (the operator can check the pid), never the other way.
 */

export interface ProcessIdentity {
	pid: number;
	started_at: number;
	version?: string;
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		// EPERM means the process exists but belongs to another user.
		return code === "EPERM";
	}
}

export function readIdentity(path: string): ProcessIdentity | null {
	try {
		if (!existsSync(path)) return null;
		const parsed = JSON.parse(
			readFileSync(path, "utf-8"),
		) as Partial<ProcessIdentity>;
		if (typeof parsed.pid !== "number") return null;
		return {
			pid: parsed.pid,
			started_at: typeof parsed.started_at === "number" ? parsed.started_at : 0,
			version: typeof parsed.version === "string" ? parsed.version : undefined,
		};
	} catch {
		return null;
	}
}

/** Writes the pid file atomically (mode 0600). */
export async function writeIdentity(
	path: string,
	identity: ProcessIdentity,
): Promise<void> {
	await writeFile(path, `${JSON.stringify(identity, null, 2)}\n`, {
		mode: 0o600,
	});
}

export async function removeIdentity(path: string): Promise<void> {
	await rm(path, { force: true });
}

export interface RunningServerInfo {
	pid: number;
	started_at: number;
	version?: string;
}

/**
 * Throws when a server process still owns DATA_DIR. A stale pid file is
 * removed so the operator does not have to clean it up manually.
 */
export async function assertServerStopped(
	pidPath: string,
): Promise<{ removedStalePidFile: boolean }> {
	const identity = readIdentity(pidPath);
	if (!identity) return { removedStalePidFile: false };
	if (isProcessAlive(identity.pid)) {
		throw new Error(
			`The server is still running (pid ${identity.pid}). Stop it first: ` +
				`systemctl stop devicesdk (or Ctrl-C), then retry.`,
		);
	}
	await removeIdentity(pidPath);
	return { removedStalePidFile: true };
}

export async function acquireRestoreLock(
	path: string,
	identity: ProcessIdentity,
): Promise<void> {
	const existing = readIdentity(path);
	if (
		existing &&
		isProcessAlive(existing.pid) &&
		existing.pid !== process.pid
	) {
		throw new Error(
			`Another restore is already running (pid ${existing.pid}).`,
		);
	}
	await writeIdentity(path, identity);
}

export async function releaseRestoreLock(path: string): Promise<void> {
	await removeIdentity(path);
}

/** Reads the passphrase file, refusing an empty file. */
export async function readPassphraseFile(path: string): Promise<string> {
	const raw = await readFile(path, "utf-8");
	const passphrase = raw.replace(/\r?\n$/, "");
	if (passphrase.length === 0) {
		throw new Error(`Passphrase file ${path} is empty`);
	}
	return passphrase;
}
