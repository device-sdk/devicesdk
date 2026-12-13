import {
	closeSync,
	existsSync,
	fsyncSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeSync,
} from "node:fs";
import { open, readFile, rm } from "node:fs/promises";

/**
 * Server/restore mutual exclusion (plans/016 F6.1).
 *
 * Two files coordinate the pair:
 * - `DATA_DIR/server.pid` is created **exclusively** by the server before it
 *   opens the database and removed by that same process on the way out;
 * - `DATA_DIR/.restore.lock` is created **exclusively** by the offline restore
 *   command before it touches anything.
 *
 * Whoever creates its file re-checks the other one, so a restore and a server
 * boot cannot both win: the loser sees a live process or a fresh lock and
 * aborts. A stale pid (process gone) is ignored and cleaned up; a stale lock
 * (crashed restore) is detected separately by its leftover undo directory, see
 * `findInterruptedRestores`.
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

/**
 * True when /proc shows a process that cannot be this server/restore (pid
 * recycled after a reboot, or the pid now belongs to something else). It is
 * deliberately conservative: an unreadable cmdline, or anything mentioning
 * bun/node, counts as "ours", so the worst case is a refusal with instructions
 * rather than two servers on one DATA_DIR.
 */
export function processLooksRecycled(pid: number): boolean {
	try {
		const raw = readFileSync(`/proc/${pid}/cmdline`);
		if (raw.length === 0) return false;
		return !/bun|node/i.test(raw.toString("utf-8"));
	} catch {
		return false;
	}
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

function parseIdentity(raw: string): ProcessIdentity | null {
	try {
		const parsed = JSON.parse(raw) as Partial<ProcessIdentity>;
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

/** Synchronous read: used where an async race would defeat the check. */
export function readIdentity(path: string): ProcessIdentity | null {
	try {
		if (!existsSync(path)) return null;
		return parseIdentity(readFileSync(path, "utf-8"));
	} catch {
		return null;
	}
}

export async function readIdentityAsync(
	path: string,
): Promise<ProcessIdentity | null> {
	try {
		return parseIdentity(await readFile(path, "utf-8"));
	} catch {
		return null;
	}
}

function serializeIdentity(identity: ProcessIdentity): string {
	return `${JSON.stringify(identity, null, 2)}\n`;
}

/**
 * Creates `path` exclusively (O_CREAT|O_EXCL) and fsyncs it, so a crash
 * immediately after this returns still leaves a readable identity. Returns
 * false when the file already exists.
 */
export function createIdentityExclusiveSync(
	path: string,
	identity: ProcessIdentity,
): boolean {
	let fd: number;
	try {
		fd = openSync(path, "wx", 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	}
	try {
		writeSync(fd, serializeIdentity(identity));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	return true;
}

/** Removes a pid file only when it still belongs to `pid`. */
export function removeIdentityIfOwnedSync(path: string, pid: number): boolean {
	const existing = readIdentity(path);
	if (!existing || existing.pid !== pid) return false;
	rmSync(path, { force: true });
	return true;
}

export async function writeIdentity(
	path: string,
	identity: ProcessIdentity,
): Promise<void> {
	const handle = await open(path, "w", 0o600);
	try {
		await handle.writeFile(serializeIdentity(identity));
	} finally {
		await handle.close();
	}
}

export async function removeIdentity(path: string): Promise<void> {
	await rm(path, { force: true });
}

export interface StoppedServerCheck {
	removedStalePidFile: boolean;
	running?: ProcessIdentity;
}

/**
 * Reports whether a server owns `DATA_DIR`. A dead pid is treated as stale;
 * with `removeStale` (everything except --dry-run) the file is cleaned up.
 */
export async function checkServerStopped(
	pidPath: string,
	options: { removeStale?: boolean } = {},
): Promise<StoppedServerCheck> {
	const identity = readIdentity(pidPath);
	if (!identity) return { removedStalePidFile: false };
	const alive = isProcessAlive(identity.pid);
	if (alive && !processLooksRecycled(identity.pid)) {
		return { removedStalePidFile: false, running: identity };
	}
	if (options.removeStale === false) return { removedStalePidFile: false };
	await removeIdentity(pidPath);
	return { removedStalePidFile: true };
}

export async function assertServerStopped(
	pidPath: string,
	options: { removeStale?: boolean } = {},
): Promise<{ removedStalePidFile: boolean }> {
	const result = await checkServerStopped(pidPath, options);
	if (result.running) {
		throw new Error(
			`The server is still running (pid ${result.running.pid}). Stop it first: ` +
				`systemctl stop devicesdk (or Ctrl-C), then retry. If you are certain ` +
				`pid ${result.running.pid} is not the server (check \`ps -fp ${result.running.pid}\`), ` +
				`delete ${pidPath} and retry.`,
		);
	}
	return { removedStalePidFile: result.removedStalePidFile };
}

/**
 * Acquires the restore lock atomically. The file is created first and the
 * caller re-checks the server pid afterwards, so a booting server that passed
 * its own check in the meantime is caught by its second check.
 */
export async function acquireRestoreLock(
	path: string,
	identity: ProcessIdentity,
): Promise<void> {
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const handle = await open(path, "wx", 0o600);
			try {
				await handle.writeFile(serializeIdentity(identity));
			} finally {
				await handle.close();
			}
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		const existing = await readIdentityAsync(path);
		if (
			existing &&
			isProcessAlive(existing.pid) &&
			existing.pid !== process.pid &&
			!processLooksRecycled(existing.pid)
		) {
			throw new Error(
				`Another restore is already running (pid ${existing.pid}). Wait for it, ` +
					`or - if \`ps -fp ${existing.pid}\` shows it is not a restore - delete ${path} and retry.`,
			);
		}
		// Stale lock (crash) or our own leftover: remove and retry the exclusive
		// create. Two restores cannot both win the retry: the second one sees a
		// live pid and aborts.
		await removeIdentity(path);
	}
	throw new Error(`Could not acquire the restore lock ${path}.`);
}

export async function releaseRestoreLock(path: string): Promise<void> {
	await removeIdentity(path);
}

export interface InterruptedRestore {
	/** Absolute path of the undo directory left by a killed restore. */
	undoDir: string;
	id: string;
}

/** Finds `.restore-undo-*` directories: a restore died mid-swap. */
export function findInterruptedRestores(dataDir: string): InterruptedRestore[] {
	let names: string[];
	try {
		names = readdirSync(dataDir);
	} catch {
		return [];
	}
	return names
		.filter((name) => name.startsWith(".restore-undo-"))
		.sort()
		.map((name) => ({
			undoDir: `${dataDir.replace(/\/+$/, "")}/${name}`,
			id: name.slice(".restore-undo-".length),
		}));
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
