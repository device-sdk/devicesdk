import { mkdirSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

export interface BlobObject {
	key: string;
	size: number;
	text(): Promise<string>;
	arrayBuffer(): Promise<ArrayBuffer>;
	json<T = unknown>(): Promise<T>;
	body: ReadableStream<Uint8Array>;
}

export interface BlobListResult {
	objects: { key: string; size: number }[];
	truncated: boolean;
	cursor?: string;
}

/**
 * Filesystem-backed blob store implementing the R2Bucket subset the API uses
 * (get / put / delete / list-with-prefix-and-cursor). Keys keep the exact R2
 * layout (`{userId}/{projectId}/{deviceId}/{versionId}.js`) as relative paths
 * under the root directory.
 */
export class FsBlobStore {
	/** Absolute directory of the store. */
	readonly root: string;

	constructor(root: string) {
		this.root = resolve(root);
		mkdirSync(this.root, { recursive: true });
	}

	/** Absolute root directory (used to redact paths from error messages). */
	rootDir(): string {
		return this.root;
	}

	/** Resolves a key to an absolute path, rejecting traversal outside root. */
	filePath(key: string): string {
		const abs = resolve(this.root, key);
		if (abs !== this.root && !abs.startsWith(this.root + sep)) {
			throw new Error(`Invalid blob key: ${key}`);
		}
		return abs;
	}

	async get(key: string): Promise<BlobObject | null> {
		const path = this.filePath(key);
		const file = Bun.file(path);
		if (!(await file.exists())) return null;
		return {
			key,
			size: file.size,
			text: () => file.text(),
			arrayBuffer: () => file.arrayBuffer(),
			json: <T = unknown>() => file.json() as Promise<T>,
			body: file.stream(),
		};
	}

	async put(
		key: string,
		value: string | ArrayBuffer | ArrayBufferView | Uint8Array,
	): Promise<void> {
		const path = this.filePath(key);
		await mkdir(dirname(path), { recursive: true });
		// Write to a temp file in the same directory, then rename: on POSIX
		// rename is atomic, so a crash or ENOSPC mid-write can never leave a
		// truncated `latest.js` served to devices.
		const tmpPath = `${path}.${crypto.randomUUID()}.tmp`;
		try {
			if (typeof value === "string") {
				await writeFile(tmpPath, value, "utf-8");
			} else if (value instanceof ArrayBuffer) {
				await writeFile(tmpPath, new Uint8Array(value));
			} else {
				await writeFile(
					tmpPath,
					new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
				);
			}
			await rename(tmpPath, path);
		} catch (error) {
			await rm(tmpPath, { force: true }).catch(() => {});
			throw error;
		}
	}

	async delete(key: string): Promise<void> {
		await rm(this.filePath(key), { force: true });
	}

	async list(options?: {
		prefix?: string;
		cursor?: string;
		limit?: number;
	}): Promise<BlobListResult> {
		const prefix = options?.prefix ?? "";
		const limit = options?.limit ?? 1000;
		// The cursor is the last returned key (an R2-style continuation token),
		// not an offset: paginating callers delete already-returned keys between
		// pages (purge/delete paths), and an offset would skip keys once the
		// list shrinks under them.
		const after = options?.cursor ?? "";

		const keys = (await this.walk(this.root)).filter(
			(k) => k.startsWith(prefix) && k > after,
		);
		keys.sort();

		const page = keys.slice(0, limit);
		const objects = await Promise.all(
			page.map(async (key) => ({
				key,
				size: (await stat(this.filePath(key))).size,
			})),
		);
		const truncated = keys.length > limit;
		return {
			objects,
			truncated,
			cursor: truncated ? page[page.length - 1] : undefined,
		};
	}

	private async walk(dir: string): Promise<string[]> {
		let entries: import("node:fs").Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return [];
		}
		const out: string[] = [];
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				out.push(...(await this.walk(full)));
			} else if (entry.isFile()) {
				// Atomic writes leave `<path>.<uuid>.tmp` files only when the
				// process dies mid-write. They are not blob keys: hide them
				// from listings (and prune them at boot).
				if (entry.name.endsWith(".tmp")) continue;
				out.push(relative(this.root, full).split(sep).join("/"));
			}
		}
		return out;
	}

	/** Best-effort removal of orphaned atomic-write temp files at boot. */
	async pruneTempFiles(): Promise<void> {
		await this.pruneTempDir(this.root);
	}

	private async pruneTempDir(dir: string): Promise<void> {
		let entries: import("node:fs").Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				await this.pruneTempDir(full);
			} else if (entry.isFile() && entry.name.endsWith(".tmp")) {
				await rm(full, { force: true }).catch(() => {});
			}
		}
	}
}
