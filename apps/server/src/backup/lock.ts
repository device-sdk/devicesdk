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
	/**
	 * `/proc/<pid>/stat` field 22 (starttime, clock ticks since boot) of the
	 * process that wrote the file. It is the only reliable way to tell "same
	 * pid" from "pid reused": a compiled server or a wrapper can have any
	 * cmdline, so name matching is not an option. Missing (older files) means
	 * "assume alive", never "recycled".
	 */
	starttime?: number;
}

/**
 * Reads field 22 (starttime) of `/proc/<pid>/stat`. The `comm` field is
 * wrapped in parentheses and may itself contain spaces and parentheses, so the
 * parse starts after the *last* `)`; fields then begin at field 3 (state) and
 * starttime is index 19 of that remainder.
 */
export function readProcessStartTime(pid: number): number | null {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf-8");
		const close = stat.lastIndexOf(")");
		if (close < 0) return null;
		const fields = stat.slice(close + 2).split(" ");
		const raw = fields[19];
		if (raw === undefined) return null;
		const value = Number(raw);
		return Number.isInteger(value) ? value : null;
	} catch {
		return null;
	}
}

/** Identity of the current process, with its starttime for later checks. */
export function ownProcessIdentity(version?: string): ProcessIdentity {
	const starttime = readProcessStartTime(process.pid);
	return {
		pid: process.pid,
		started_at: Date.now(),
		...(version ? { version } : {}),
		...(starttime !== null ? { starttime } : {}),
	};
}

/**
 * True when the pid in `identity` now belongs to a *different* process than
 * the one that wrote the record: the recorded starttime no longer matches.
 *
 * No `/proc`, an unreadable stat, or a record without a starttime is treated as
 * "still alive" - the failure mode stays a refusal with recovery instructions,
 * never two servers on one DATA_DIR.
 */
export function processLooksRecycled(identity: ProcessIdentity): boolean {
	if (identity.starttime === undefined) return false;
	const current = readProcessStartTime(identity.pid);
	if (current === null) return false;
	return current !== identity.starttime;
}

/** The record still identifies a live, non-recycled process. */
export function identityIsLive(identity: ProcessIdentity): boolean {
	return isProcessAlive(identity.pid) && !processLooksRecycled(identity);
}

/**
 * Boot decision for an existing `server.pid`: refuse only when it belongs to a
 * live, non-recycled process other than this one. A recycled pid (starttime
 * mismatch) must not keep the server down after a reboot.
 */
export function existingServerShouldBlockBoot(
	identity: ProcessIdentity | null,
	selfPid: number = process.pid,
): boolean {
	return Boolean(
		identity && identity.pid !== selfPid && identityIsLive(identity),
	);
}

/** Boot decision for a `.restore.lock` left behind by a restore. */
export function restoreLockShouldBlockBoot(
	identity: ProcessIdentity | null,
): boolean {
	return Boolean(identity && identityIsLive(identity));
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
			...(typeof parsed.starttime === "number"
				? { starttime: parsed.starttime }
				: {}),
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
	/** The file exists but holds no usable identity (empty/truncated/wrong JSON). */
	corruptPidFile?: boolean;
}

export type IdentityFileState = "missing" | "ok" | "corrupt";

/** Distinguishes "no pid file" from "a pid file we cannot trust". */
export function identityFileState(path: string): IdentityFileState {
	if (!existsSync(path)) return "missing";
	try {
		return parseIdentity(readFileSync(path, "utf-8")) ? "ok" : "corrupt";
	} catch {
		return "corrupt";
	}
}

/**
 * Reports whether a server owns `DATA_DIR`. A dead pid is treated as stale;
 * with `removeStale` (everything except --dry-run) the file is cleaned up.
 */
export async function checkServerStopped(
	pidPath: string,
	options: { removeStale?: boolean } = {},
): Promise<StoppedServerCheck> {
	const state = identityFileState(pidPath);
	if (state === "missing") return { removedStalePidFile: false };
	if (state === "corrupt") {
		return { removedStalePidFile: false, corruptPidFile: true };
	}
	const identity = readIdentity(pidPath);
	if (!identity) return { removedStalePidFile: false };
	if (identityIsLive(identity)) {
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
	if (result.corruptPidFile) {
		throw new Error(
			`${pidPath} is empty or unreadable, so it cannot prove that no server is ` +
				`running. Confirm with \`ps -fp <pid>\` / \`systemctl status devicesdk\`, then ` +
				`delete ${pidPath} and retry.`,
		);
	}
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
		if (identityFileState(path) === "corrupt") {
			throw new Error(
				`${path} exists but is empty or unreadable, so it cannot prove that no ` +
					`restore is running. Confirm with \`ps -fp <pid>\`, delete ${path} and retry.`,
			);
		}
		const existing = await readIdentityAsync(path);
		if (existing && existing.pid !== process.pid && identityIsLive(existing)) {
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
