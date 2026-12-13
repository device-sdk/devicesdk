import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scrypt,
} from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { PassThrough, Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { BackupError } from "./errors.js";
import {
	type BackupManifest,
	MANIFEST_PATH,
	MAX_MANIFEST_BYTES,
	parseBackupManifest,
	serializeBackupManifest,
} from "./format.js";
import { createSha256 } from "./hash.js";
import { readTar, type TarEntry, TarWriter } from "./tar.js";

/**
 * Backup container: gzip(tar) or `DSBK1` + AES-256-GCM(gzip(tar)) + tag.
 *
 * Encryption exists because the archive contains password/token hashes, HMAC
 * secrets and the user scripts in clear. It is optional: a self-hosted server
 * on a trusted disk can rely on the 0600 file instead, while an operator
 * copying the archive off-site should always use a passphrase.
 *
 * Layout (all integers big-endian):
 *
 *   offset  size  field
 *   0       5     magic "DSBK1"
 *   5       1     header version (1)
 *   6       1     KDF id (1 = scrypt)
 *   7       1     log2(N)
 *   8       4     r
 *   12      4     p
 *   16      16    scrypt salt
 *   32      12    AES-GCM IV
 *   44      ...   ciphertext
 *   end-16  16    AES-GCM tag
 *
 * The tag sits at the end (not in the header) so the writer can stream the
 * whole archive without seeking; readers open the file, read the 60-byte
 * header and the trailing tag, then stream the ciphertext. A wrong passphrase
 * and tampering are indistinguishable (both fail the GCM check) and reported
 * as `passphrase_failed`.
 */

export const ARCHIVE_MAGIC = new TextEncoder().encode("DSBK1");
export const CONTAINER_HEADER_BYTES = 60;
export const GCM_TAG_BYTES = 16;

/**
 * Internal marker for "we tore this archive down on purpose". It is not a
 * BackupError: it must never be reported to a caller or mistaken for a
 * decryption failure.
 */
class ArchiveStreamClosedError extends Error {
	readonly synthetic = true;
	constructor() {
		super("backup archive stream closed");
		this.name = "ArchiveStreamClosedError";
	}
}

const KDF_ID_SCRYPT = 1;
const SCRYPT_N = 1 << 15; // 32768 (about 32 MiB, ~100 ms)
const SCRYPT_R = 8;
const SCRYPT_P = 1;
// 128 MiB: enough for the 32 MiB default with headroom, small enough that a
// hostile archive cannot make the server allocate gigabytes. Combined with the
// 128*N*r check below, logN/r pairs above this budget are rejected.
const SCRYPT_MAXMEM = 128 * 1024 * 1024;

export interface ArchiveFile {
	path: string;
	size: number;
	mode: number;
	mtime: number;
	/** Opens the payload for streaming (must yield exactly `size` bytes). */
	open: () => AsyncIterable<Uint8Array>;
}

export interface WriteArchiveOptions {
	/** Destination file; the caller is responsible for picking a temp name. */
	path: string;
	manifest: BackupManifest;
	files: readonly ArchiveFile[];
	/** When set (non-empty), the archive is encrypted with AES-256-GCM. */
	passphrase?: string | null;
}

export interface WriteArchiveResult {
	encrypted: boolean;
	size: number;
}

/**
 * Bounded producer/consumer queue used to connect the pull-based tar writer to
 * the push-based gzip stream without buffering a whole database in memory.
 */
class ChunkQueue implements AsyncIterable<Uint8Array> {
	private chunks: Uint8Array[] = [];
	private bytes = 0;
	private closed = false;
	private error: unknown;
	private waiters: Array<() => void> = [];
	private readonly maxBytes: number;

	constructor(maxBytes = 1024 * 1024) {
		this.maxBytes = maxBytes;
	}

	private wake(): void {
		const waiters = this.waiters;
		this.waiters = [];
		for (const wake of waiters) wake();
	}

	async push(chunk: Uint8Array): Promise<void> {
		if (chunk.byteLength === 0) return;
		while (this.bytes >= this.maxBytes && !this.closed) {
			await new Promise<void>((resolve) => this.waiters.push(resolve));
		}
		if (this.error) throw this.error;
		if (this.closed) throw new Error("archive writer closed early");
		this.chunks.push(chunk);
		this.bytes += chunk.byteLength;
		this.wake();
	}

	close(): void {
		this.closed = true;
		this.wake();
	}

	fail(error: unknown): void {
		this.error = error;
		this.closed = true;
		this.wake();
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
		for (;;) {
			if (this.error) throw this.error;
			const head = this.chunks.shift();
			if (head) {
				this.bytes -= head.byteLength;
				this.wake();
				yield head;
				continue;
			}
			if (this.closed) return;
			await new Promise<void>((resolve) => this.waiters.push(resolve));
		}
	}
}

interface KdfParams {
	logN: number;
	r: number;
	p: number;
}

/**
 * scrypt is deliberately asynchronous: it is CPU- and memory-hard (~32 MiB,
 * ~100 ms), and the server must keep serving devices while an archive is
 * created or opened.
 */
function deriveKey(
	passphrase: string,
	salt: Uint8Array,
	params: KdfParams,
): Promise<Buffer> {
	const N = 1 << params.logN;
	// Reject absurd headers before scrypt allocates: a hostile archive must not
	// be able to make the server request 2^20 * r * 128 bytes.
	if (
		!Number.isInteger(params.logN) ||
		params.logN < 10 ||
		params.logN > 20 ||
		params.r < 1 ||
		params.r > 32 ||
		params.p < 1 ||
		params.p > 16 ||
		128 * N * params.r > SCRYPT_MAXMEM
	) {
		return Promise.reject(
			new BackupError(
				"invalid_format",
				"Refusing an archive with invalid scrypt parameters",
				{ logN: params.logN, r: params.r, p: params.p },
			),
		);
	}
	return new Promise<Buffer>((resolve, reject) => {
		scrypt(
			passphrase.normalize("NFC"),
			salt,
			32,
			{ N, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM },
			(error, key) => {
				if (error) {
					reject(
						new BackupError(
							"invalid_format",
							`Could not derive the backup key: ${error.message}`,
						),
					);
					return;
				}
				resolve(key as Buffer);
			},
		);
	});
}

function buildContainerHeader(salt: Uint8Array, iv: Uint8Array): Uint8Array {
	const header = new Uint8Array(CONTAINER_HEADER_BYTES);
	header.set(ARCHIVE_MAGIC, 0);
	header[5] = 1;
	header[6] = KDF_ID_SCRYPT;
	header[7] = Math.log2(SCRYPT_N);
	const view = new DataView(
		header.buffer,
		header.byteOffset,
		header.byteLength,
	);
	view.setUint32(8, SCRYPT_R, false);
	view.setUint32(12, SCRYPT_P, false);
	header.set(salt, 16);
	header.set(iv, 32);
	return header;
}

interface ParsedContainerHeader {
	logN: number;
	r: number;
	p: number;
	salt: Uint8Array;
	iv: Uint8Array;
}

function parseContainerHeader(bytes: Uint8Array): ParsedContainerHeader {
	if (bytes.byteLength !== CONTAINER_HEADER_BYTES) {
		throw new BackupError(
			"corrupt_archive",
			"Encrypted backup header is truncated",
		);
	}
	for (let i = 0; i < ARCHIVE_MAGIC.byteLength; i++) {
		if (bytes[i] !== ARCHIVE_MAGIC[i]) {
			throw new BackupError("invalid_format", "Not a DeviceSDK backup archive");
		}
	}
	if (bytes[5] !== 1) {
		throw new BackupError(
			"unsupported_format_version",
			`Encrypted backup container v${bytes[5]} is not supported`,
		);
	}
	if (bytes[6] !== KDF_ID_SCRYPT) {
		throw new BackupError(
			"invalid_format",
			`Unknown backup KDF id ${bytes[6]} (only scrypt is supported)`,
		);
	}
	const logN = bytes[7] as number;
	if (logN < 10 || logN > 20) {
		throw new BackupError(
			"invalid_format",
			`Refusing backup header with scrypt cost 2^${logN}`,
		);
	}
	const r = Buffer.from(bytes.subarray(8, 12)).readUInt32BE(0);
	const p = Buffer.from(bytes.subarray(12, 16)).readUInt32BE(0);
	if (r < 1 || r > 32 || p < 1 || p > 16) {
		throw new BackupError(
			"invalid_format",
			"Refusing backup header with invalid scrypt parameters",
		);
	}
	return {
		logN,
		r,
		p,
		salt: bytes.slice(16, 32),
		iv: bytes.slice(32, 44),
	};
}

function assertPassphrase(
	passphrase: string | null | undefined,
): string | null {
	if (passphrase === undefined || passphrase === null || passphrase === "") {
		return null;
	}
	if (typeof passphrase !== "string") {
		throw new BackupError("invalid_format", "Passphrase must be a string");
	}
	if (passphrase.length > 1024) {
		throw new BackupError(
			"invalid_format",
			"Passphrase is too long (max 1024 characters)",
		);
	}
	return passphrase;
}

/**
 * Writes `manifest.json` + every file as a gzip(tar), optionally encrypted, to
 * `options.path`. The file is created with mode 0600.
 */
export async function writeBackupArchive(
	options: WriteArchiveOptions,
): Promise<WriteArchiveResult> {
	const passphrase = assertPassphrase(options.passphrase);
	const manifestBytes = new TextEncoder().encode(
		serializeBackupManifest(options.manifest),
	);
	const queue = new ChunkQueue();
	const tar = new TarWriter((chunk) => queue.push(chunk));
	const mtime = Math.floor(options.manifest.created_at_ms / 1000);

	const tarPump = (async () => {
		try {
			await tar.addFile(
				MANIFEST_PATH,
				manifestBytes.byteLength,
				manifestBytes,
				{
					mode: 0o600,
					mtime,
				},
			);
			for (const file of options.files) {
				await tar.addFile(file.path, file.size, file.open(), {
					mode: file.mode,
					mtime: file.mtime,
				});
			}
			await tar.finish();
			queue.close();
		} catch (error) {
			queue.fail(error);
			throw error;
		}
	})();

	const gz = Readable.from(queue).pipe(createGzip());
	const dest = createWriteStream(options.path, { mode: 0o600, flags: "wx" });

	const writer = passphrase ? Readable.from(encryptChunks(gz, passphrase)) : gz;

	try {
		await Promise.all([tarPump, pipeline(writer, dest)]);
	} catch (error) {
		// Unblock a tar writer waiting for queue space when the sink failed.
		queue.fail(error);
		await rm(options.path, { force: true }).catch(() => {});
		throw error;
	}

	const info = await stat(options.path);
	return { encrypted: Boolean(passphrase), size: info.size };
}

async function* encryptChunks(
	source: AsyncIterable<Uint8Array>,
	passphrase: string,
): AsyncGenerator<Uint8Array> {
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = await deriveKey(passphrase, salt, {
		logN: Math.log2(SCRYPT_N),
		r: SCRYPT_R,
		p: SCRYPT_P,
	});
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const header = buildContainerHeader(salt, iv);
	// The header carries the salt and IV: authenticating it as AAD means a
	// flipped KDF parameter or IV fails the tag instead of deriving garbage.
	cipher.setAAD(header);
	yield header;
	for await (const chunk of source) {
		const out = cipher.update(chunk);
		if (out.byteLength > 0) yield out;
	}
	const final = cipher.final();
	if (final.byteLength > 0) yield final;
	yield cipher.getAuthTag();
}

export interface OpenArchiveOptions {
	/** Archive file on disk (the API never parses an upload stream). */
	path: string;
	/** Required for encrypted archives; ignored for plain ones. */
	passphrase?: string | null;
}

export interface OpenArchiveResult {
	manifest: BackupManifest;
	encrypted: boolean;
	/** Remaining entries, in archive order (manifest.json already consumed). */
	entries: AsyncGenerator<TarEntry>;
	/** Releases the underlying file streams (safe to call more than once). */
	close: () => Promise<void>;
}

async function readAt(
	path: string,
	offset: number,
	length: number,
): Promise<Uint8Array> {
	const handle = await open(path, "r");
	try {
		const buffer = new Uint8Array(length);
		const { bytesRead } = await handle.read(buffer, 0, length, offset);
		if (bytesRead !== length) {
			throw new BackupError("corrupt_archive", "Backup archive is truncated");
		}
		return buffer;
	} finally {
		await handle.close();
	}
}

function isEncrypted(head: Uint8Array): boolean {
	return ARCHIVE_MAGIC.every((byte, index) => head[index] === byte);
}

/**
 * Opens an archive, verifies its magic/container and returns the parsed
 * manifest plus a generator over the remaining entries. The caller must
 * consume (and verify) every entry.
 */
export async function openBackupArchive(
	options: OpenArchiveOptions,
): Promise<OpenArchiveResult> {
	const info = await stat(options.path);
	if (!info.isFile()) {
		throw new BackupError("invalid_format", "Backup path is not a file");
	}
	if (info.size < CONTAINER_HEADER_BYTES + GCM_TAG_BYTES) {
		throw new BackupError("corrupt_archive", "Backup archive is too small");
	}
	const head = await readAt(options.path, 0, Math.min(info.size, 8));
	const encrypted = isEncrypted(head);

	let body: Readable;
	if (encrypted) {
		const passphrase = assertPassphrase(options.passphrase);
		if (!passphrase) {
			throw new BackupError(
				"passphrase_required",
				"This backup is encrypted. Provide the passphrase (CLI: --passphrase-file, server: --passphrase-file).",
			);
		}
		const headerBytes = await readAt(options.path, 0, CONTAINER_HEADER_BYTES);
		const header = parseContainerHeader(headerBytes);
		const tag = await readAt(
			options.path,
			info.size - GCM_TAG_BYTES,
			GCM_TAG_BYTES,
		);
		const key = await deriveKey(passphrase, header.salt, header);
		const decipher = createDecipheriv("aes-256-gcm", key, header.iv);
		decipher.setAAD(headerBytes);
		decipher.setAuthTag(tag);
		const cipherStream = createReadStream(options.path, {
			start: CONTAINER_HEADER_BYTES,
			end: info.size - GCM_TAG_BYTES - 1,
		});
		body = Readable.from(decryptChunks(cipherStream, decipher));
	} else {
		body = createReadStream(options.path);
	}

	// Decompress with an explicit pump (not pipe+pipe) so the *source* stream
	// is always driven to EOF: for an encrypted archive that is the only way
	// decipher.final() runs and the GCM tag is verified. `plainDone` resolves
	// after the source was fully consumed (tag ok) or rejects (tag wrong).
	const {
		stream: plain,
		done: plainDone,
		destroy: destroyPlain,
	} = gunzipSource(asAsyncIterable(body));
	const tarEntries = readTar(plain);

	let first: IteratorResult<TarEntry>;
	try {
		first = await tarEntries.next();
	} catch (error) {
		throw mapStreamError(error, encrypted);
	}
	if (first.done) {
		throw new BackupError("invalid_format", "Backup archive is empty");
	}
	if (first.value.header.path !== MANIFEST_PATH) {
		throw new BackupError(
			"invalid_format",
			`Backup archive must start with ${MANIFEST_PATH}, found ${first.value.header.path}`,
		);
	}
	const manifestBytes = await collectEntry(first.value, MAX_MANIFEST_BYTES);
	let manifest: BackupManifest;
	try {
		manifest = parseBackupManifest(
			JSON.parse(new TextDecoder().decode(manifestBytes)),
		);
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new BackupError(
				"invalid_format",
				"Backup manifest is not valid JSON",
			);
		}
		throw error;
	}

	// For an encrypted archive the definitive verdict is the container's: a
	// tampered ciphertext can look like a truncated tar before GCM (or the gzip
	// CRC) has spoken. On any stream error, tear the pump down and prefer the
	// container error when it produced one.
	const resolveStreamError = async (error: unknown): Promise<unknown> => {
		if (encrypted) {
			destroyPlain();
			const containerError = await plainDone.catch((reason) => reason);
			// A genuine container verdict wins: decryptChunks reports a wrong
			// passphrase or a bad tag as a typed BackupError, and that is the root
			// cause behind any downstream gzip/tar symptom.
			if (containerError instanceof BackupError) return containerError;
			// The container was fine (authentic archive): a real tar/manifest
			// BackupError is the actual problem, never "wrong passphrase". Only the
			// synthetic close marker (our own teardown) is ignored.
			if (
				error instanceof BackupError &&
				!(error instanceof ArchiveStreamClosedError)
			) {
				return error;
			}
		}
		return mapStreamError(error, encrypted);
	};

	const entries = (async function* forward(): AsyncGenerator<TarEntry> {
		try {
			for (;;) {
				let next: IteratorResult<TarEntry>;
				try {
					next = await tarEntries.next();
				} catch (error) {
					throw await resolveStreamError(error);
				}
				if (next.done) break;
				const entry = next.value;
				yield {
					header: entry.header,
					chunks: async function* mapped(): AsyncGenerator<Uint8Array> {
						try {
							yield* entry.chunks();
						} catch (error) {
							throw await resolveStreamError(error);
						}
					},
				};
			}
			// The tar ended: readTar already drained the decompressed stream and
			// rejected trailing non-zero bytes. Now prove the container is intact
			// (GCM tag / gzip CRC) before the caller treats the archive as valid.
			await plainDone;
		} catch (error) {
			throw mapStreamError(error, encrypted);
		}
	})();

	let closed = false;
	return {
		manifest,
		encrypted,
		entries,
		close: async () => {
			if (closed) return;
			closed = true;
			destroyPlain();
			body.destroy();
			// A destroy can reject the pump; close() must not leak that - and it
			// must not wait forever on a stream that refuses to settle.
			await Promise.race([plainDone.catch(() => {}), closeTimeout()]);
		},
	};
}

/**
 * Reads only the manifest of an archive (used by the restore command to
 * refuse a too-new schema before extracting gigabytes).
 */
export async function readBackupManifest(
	options: OpenArchiveOptions,
): Promise<{ manifest: BackupManifest; encrypted: boolean }> {
	const opened = await openBackupArchive(options);
	await opened.close();
	return { manifest: opened.manifest, encrypted: opened.encrypted };
}

/**
 * Pumps `source` into a gunzip stream and exposes the decompressed bytes as an
 * async iterable, with a `done` promise for the source itself. Splitting them
 * matters for encryption: gzip reaches its end before the ciphertext does, so
 * only `done` reports a bad GCM tag.
 */
function gunzipSource(source: AsyncIterable<Uint8Array>): {
	stream: AsyncIterable<Uint8Array>;
	done: Promise<void>;
	destroy: () => void;
} {
	const gunzip = createGunzip();
	const out = new PassThrough({ highWaterMark: 256 * 1024 });
	gunzip.on("error", (error) => out.destroy(error));
	gunzip.pipe(out);
	// A `destroy()` without an error emits only 'close', never 'drain' or
	// 'error': a pump parked on `once(gunzip, "drain")` would wait forever and
	// `done` would never settle (close()/readBackupManifest hang). Destroying
	// with an error makes events.once reject, and this promise also races the
	// drain explicitly.
	const closed = new Promise<never>((_, reject) => {
		gunzip.once("close", () => reject(new ArchiveStreamClosedError()));
	});
	void closed.catch(() => {});
	const done = (async () => {
		try {
			for await (const chunk of source) {
				if (!gunzip.write(chunk)) {
					await Promise.race([once(gunzip, "drain"), closed]);
				}
			}
			gunzip.end();
			await finished(gunzip);
		} catch (error) {
			// Never destroy `out` here: it can still hold decompressed bytes the
			// consumer has not read yet, and discarding them would turn "the GCM
			// tag is wrong" into a confusing truncated-tar error. Flush what the
			// gunzip already decoded, signal EOF, and let `done` carry the real
			// error to whoever awaits it.
			try {
				gunzip.end();
				await finished(gunzip);
			} catch {
				gunzip.destroy();
			}
			try {
				out.end();
			} catch {
				// out was already destroyed; nothing to flush.
			}
			throw error;
		}
	})();
	// Avoid an unhandled rejection when a consumer only iterates `stream`.
	void done.catch(() => {});
	return {
		stream: asAsyncIterable(out),
		done,
		destroy: () => {
			// With an error so a pump waiting for 'drain' wakes up.
			gunzip.destroy(new ArchiveStreamClosedError());
			out.destroy();
		},
	};
}

async function* decryptChunks(
	source: AsyncIterable<Uint8Array>,
	decipher: ReturnType<typeof createDecipheriv>,
): AsyncGenerator<Uint8Array> {
	try {
		for await (const chunk of source) {
			const out = decipher.update(chunk);
			if (out.byteLength > 0) yield out;
		}
		const final = decipher.final();
		if (final.byteLength > 0) yield final;
	} catch (error) {
		// GCM failure is indistinguishable from a wrong passphrase.
		throw new BackupError(
			"passphrase_failed",
			"Could not decrypt the backup: wrong passphrase or the archive was modified.",
		);
	}
}

/** Upper bound for close(): a wedged stream must not wedge the caller. */
function closeTimeout(): Promise<void> {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, 2000);
		// Never keep a process alive just for this timer.
		(timer as { unref?: () => void }).unref?.();
	});
}

function asAsyncIterable(stream: Readable): AsyncIterable<Uint8Array> {
	return stream as unknown as AsyncIterable<Uint8Array>;
}

function mapStreamError(error: unknown, encrypted: boolean): unknown {
	if (error instanceof BackupError) return error;
	// Past the GCM envelope every stream error means the plaintext was garbage
	// (wrong passphrase or tampering), which is what the caller needs to know.
	if (encrypted) {
		return new BackupError(
			"passphrase_failed",
			"Could not decrypt the backup: wrong passphrase or the archive was modified.",
		);
	}
	const code = (error as NodeJS.ErrnoException)?.code;
	// Real filesystem failures (missing file, permissions) keep their identity;
	// anything else thrown by the gzip/tar stream is a corrupt archive.
	if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new BackupError(
		"corrupt_archive",
		`Backup archive is corrupt: ${message}`,
	);
}

/** Buffers an entry with a hard cap (the manifest and nothing else). */
export async function collectEntry(
	entry: TarEntry,
	maxBytes: number,
): Promise<Uint8Array> {
	if (entry.header.size > maxBytes) {
		throw new BackupError(
			"invalid_format",
			`Backup entry ${entry.header.path} exceeds ${maxBytes} bytes`,
		);
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of entry.chunks()) {
		total += chunk.byteLength;
		chunks.push(chunk);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

export interface VerifyArchiveOptions extends OpenArchiveOptions {
	/**
	 * Optional streaming consumer (e.g. the restore writing to staging). It is
	 * called with the manifest entry and its chunks; the verifier still hashes
	 * and compares every byte before the overall result is reported.
	 */
	onEntry?: (
		entry: BackupManifest["entries"][number],
		entryStream: TarEntry,
	) => Promise<void>;
}

export interface VerifyArchiveResult {
	manifest: BackupManifest;
	encrypted: boolean;
	verified: { files: number; bytes: number };
}

/**
 * Full verification: container, manifest, entry list (no duplicates, no
 * extras, nothing missing) and every file's size/SHA-256.
 */
export async function verifyBackupArchive(
	options: VerifyArchiveOptions,
): Promise<VerifyArchiveResult> {
	const opened = await openBackupArchive(options);
	try {
		const expected = new Map(
			opened.manifest.entries.map((entry) => [entry.path, entry]),
		);
		let files = 0;
		let bytes = 0;

		for await (const entry of opened.entries) {
			const manifestEntry = expected.get(entry.header.path);
			if (!manifestEntry) {
				throw new BackupError(
					"manifest_mismatch",
					`Backup archive contains ${entry.header.path}, which the manifest does not list`,
					{ path: entry.header.path },
				);
			}
			if (entry.header.type !== "file") {
				throw new BackupError(
					"unsupported_entry_type",
					`Backup archive contains a ${entry.header.type} entry: ${entry.header.path}`,
				);
			}
			if (entry.header.size !== manifestEntry.size) {
				throw new BackupError(
					"checksum_mismatch",
					`Backup entry ${entry.header.path} has size ${entry.header.size}, manifest says ${manifestEntry.size}`,
				);
			}
			const hash = createSha256();
			let total = 0;
			const upstream = entry.chunks();
			if (options.onEntry) {
				// Tee: hash while the consumer writes, then assert the digest before
				// moving on. The consumer must not consume the entry itself.
				const staged = (async function* tee(): AsyncGenerator<Uint8Array> {
					for await (const chunk of upstream) {
						hash.update(chunk);
						total += chunk.byteLength;
						yield chunk;
					}
				})();
				const facade: TarEntry = {
					header: entry.header,
					chunks: () => staged,
				};
				await options.onEntry(manifestEntry, facade);
				// The consumer may have abandoned the stream early (e.g. --dry-run
				// extracts only the database): drain the rest so the digest covers
				// the whole file. The tee above already hashed each chunk once.
				for await (const _chunk of staged) {
					// discard
				}
			} else {
				for await (const chunk of upstream) {
					hash.update(chunk);
					total += chunk.byteLength;
				}
			}
			if (total !== manifestEntry.size) {
				throw new BackupError(
					"checksum_mismatch",
					`Backup entry ${entry.header.path} is truncated (${total} != ${manifestEntry.size} bytes)`,
				);
			}
			const digest = hash.digest();
			if (digest !== manifestEntry.sha256) {
				throw new BackupError(
					"checksum_mismatch",
					`Backup entry ${entry.header.path} does not match its SHA-256 (archive was modified or corrupted)`,
					{
						path: entry.header.path,
						expected: manifestEntry.sha256,
						actual: digest,
					},
				);
			}
			files++;
			bytes += total;
			expected.delete(entry.header.path);
		}

		if (expected.size > 0) {
			throw new BackupError(
				"manifest_mismatch",
				`Backup archive is missing ${expected.size} file(s) listed in its manifest: ${[
					...expected.keys(),
				].join(", ")}`,
				{ missing: [...expected.keys()] },
			);
		}
		return {
			manifest: opened.manifest,
			encrypted: opened.encrypted,
			verified: { files, bytes },
		};
	} finally {
		// Destroy the file streams even when verification failed half-way.
		await opened.close();
	}
}

/** Moves a finished archive into place (same directory ⇒ atomic on POSIX). */
export async function commitArchiveFile(
	tempPath: string,
	finalPath: string,
): Promise<void> {
	await rename(tempPath, finalPath);
}
