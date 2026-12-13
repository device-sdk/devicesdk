import { BackupError } from "./errors.js";
import {
	assertSafeArchivePath,
	MAX_ARCHIVE_PATH_LENGTH,
	MAX_ENTRY_BYTES,
} from "./format.js";

/**
 * Minimal ustar reader/writer for the backup archive (plans/016 F6.1).
 *
 * Deliberately small and strict instead of a general tar library:
 * - only regular files (`0`/NUL) and directories (`5`) are accepted;
 * - GNU long-name (`L`), pax (`x`, `g`), symlink, hardlink, device and fifo
 *   headers are rejected, because the writer never emits them and a restore
 *   must never follow a link out of the staging directory;
 * - paths go through `assertSafeArchivePath` (no absolute, no `..`, no
 *   backslash, no NUL) before they touch the filesystem (zip-slip);
 * - checksums are verified for every header and every entry size is bounded.
 */

const BLOCK = 512;
const NAME_LIMIT = 100;

export interface TarHeader {
	path: string;
	size: number;
	mode: number;
	/** Seconds since the epoch; 0 is allowed and common. */
	mtime: number;
	type: "file" | "directory";
}

function pad(value: string | number, length: number): string {
	return `${value}`.padStart(length, "0");
}

function writeOctal(
	block: Uint8Array,
	offset: number,
	length: number,
	value: number,
): void {
	// length includes the trailing NUL for the 12-byte fields; the checksum
	// field is written separately (6 octal digits + NUL + space).
	const digits = length - 1;
	const encoded = pad(Math.max(0, value).toString(8), digits);
	if (encoded.length > digits) {
		throw new BackupError(
			"invalid_format",
			`Value ${value} does not fit in a ${digits}-digit tar octal field`,
		);
	}
	block.set(new TextEncoder().encode(encoded), offset);
}

function writeString(
	block: Uint8Array,
	offset: number,
	length: number,
	value: string,
): void {
	const encoded = new TextEncoder().encode(value);
	// Exact fills (ustar magic "ustar\0", version "00") are valid; only an
	// overflow is an error. Fields that need a terminator keep one because
	// their values are always shorter than the field.
	if (encoded.length > length) {
		throw new BackupError(
			"invalid_format",
			`tar field does not fit: ${value.slice(0, 40)}…`,
		);
	}
	block.set(encoded, offset);
}

function parseOctal(
	block: Uint8Array,
	offset: number,
	length: number,
	what: string,
): number {
	let text = "";
	for (let i = offset; i < offset + length; i++) {
		const byte = block[i] as number;
		if (byte === 0 || byte === 0x20) break;
		text += String.fromCharCode(byte);
	}
	if (text === "") return 0;
	if (!/^[0-7]+$/.test(text)) {
		throw new BackupError("corrupt_archive", `Invalid octal field for ${what}`);
	}
	return Number.parseInt(text, 8);
}

function parseString(
	block: Uint8Array,
	offset: number,
	length: number,
): string {
	let end = offset;
	while (end < offset + length && block[end] !== 0) end++;
	return new TextDecoder().decode(block.subarray(offset, end));
}

/** Encodes one 512-byte ustar header. */
export function encodeTarHeader(header: TarHeader): Uint8Array {
	const block = new Uint8Array(BLOCK);
	const [path, prefix] = splitPath(header.path);
	writeString(block, 0, NAME_LIMIT, path);
	writeOctal(block, 100, 8, header.mode & 0o7777);
	writeOctal(block, 108, 8, 0);
	writeOctal(block, 116, 8, 0);
	writeOctal(block, 124, 12, header.size);
	writeOctal(block, 136, 12, Math.max(0, Math.floor(header.mtime)));
	block[156] = header.type === "directory" ? 0x35 : 0x30;
	writeString(block, 257, 6, "ustar");
	writeString(block, 263, 2, "00");
	writeString(block, 345, 155, prefix);
	// Checksum: sum of all header bytes with the checksum field as spaces.
	for (let i = 148; i < 156; i++) block[i] = 0x20;
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) sum += block[i] as number;
	block.set(new TextEncoder().encode(`${pad(sum.toString(8), 6)}\0 `), 148);
	return block;
}

/** Splits a path into the ustar name/prefix pair, or throws when too long. */
function splitPath(path: string): [string, string] {
	const bytes = new TextEncoder().encode(path).length;
	if (bytes > MAX_ARCHIVE_PATH_LENGTH) {
		throw new BackupError(
			"invalid_format",
			`Archive path is too long (${bytes} bytes): ${path}`,
		);
	}
	if (bytes < NAME_LIMIT) return [path, ""];
	// Keep the basename inside `name` and put the rest in `prefix`.
	const segments = path.split("/");
	let name = segments.pop() as string;
	while (segments.length > 0) {
		const candidate = `${segments[segments.length - 1]}/${name}`;
		if (new TextEncoder().encode(candidate).length >= NAME_LIMIT) break;
		name = candidate;
		segments.pop();
	}
	const prefix = segments.join("/");
	if (
		new TextEncoder().encode(prefix).length >= 155 ||
		new TextEncoder().encode(name).length >= NAME_LIMIT
	) {
		throw new BackupError(
			"invalid_format",
			`Archive path cannot be split into a ustar header: ${path}`,
		);
	}
	return [name, prefix];
}

export type TarSink = (chunk: Uint8Array) => Promise<void>;

/** Streaming tar writer: header, data, zero padding, two zero blocks at end. */
export class TarWriter {
	private readonly sink: TarSink;
	private finished = false;

	constructor(sink: TarSink) {
		this.sink = sink;
	}

	async addDirectory(
		path: string,
		options?: { mode?: number; mtime?: number },
	): Promise<void> {
		const normalized = path.endsWith("/") ? path.slice(0, -1) : path;
		assertSafeArchivePath(normalized);
		await this.sink(
			encodeTarHeader({
				path: `${normalized}/`,
				size: 0,
				mode: options?.mode ?? 0o755,
				mtime: options?.mtime ?? 0,
				type: "directory",
			}),
		);
	}

	async addFile(
		path: string,
		size: number,
		source: Uint8Array | AsyncIterable<Uint8Array>,
		options?: { mode?: number; mtime?: number },
	): Promise<void> {
		assertSafeArchivePath(path);
		if (!Number.isInteger(size) || size < 0 || size > MAX_ENTRY_BYTES) {
			throw new BackupError(
				"invalid_format",
				`Refusing to archive ${path}: invalid size ${size}`,
			);
		}
		await this.sink(
			encodeTarHeader({
				path,
				size,
				mode: options?.mode ?? 0o600,
				mtime: options?.mtime ?? 0,
				type: "file",
			}),
		);
		let written = 0;
		if (source instanceof Uint8Array) {
			if (source.byteLength !== size) {
				throw new BackupError(
					"manifest_mismatch",
					`Entry ${path} changed size while archiving (${source.byteLength} != ${size})`,
				);
			}
			written = source.byteLength;
			if (written > 0) await this.sink(source);
		} else {
			for await (const chunk of source) {
				written += chunk.byteLength;
				if (written > size) {
					throw new BackupError(
						"manifest_mismatch",
						`Entry ${path} grew while archiving (more than ${size} bytes)`,
					);
				}
				if (chunk.byteLength > 0) await this.sink(chunk);
			}
			if (written !== size) {
				throw new BackupError(
					"manifest_mismatch",
					`Entry ${path} shrank while archiving (${written} != ${size} bytes)`,
				);
			}
		}
		const padding = (BLOCK - (size % BLOCK)) % BLOCK;
		if (padding > 0) await this.sink(new Uint8Array(padding));
	}

	/** Writes the end-of-archive marker. Idempotent. */
	async finish(): Promise<void> {
		if (this.finished) return;
		this.finished = true;
		await this.sink(new Uint8Array(BLOCK * 2));
	}
}

/**
 * Buffered reader over an async chunk stream, so the tar parser can ask for
 * exact byte counts while keeping backpressure.
 */
class ByteSource {
	private readonly iterator: AsyncIterator<Uint8Array>;
	private pending: Uint8Array[] = [];
	private pendingBytes = 0;
	private ended = false;

	constructor(source: AsyncIterable<Uint8Array>) {
		this.iterator = source[Symbol.asyncIterator]();
	}

	private async fill(min: number): Promise<void> {
		while (this.pendingBytes < min && !this.ended) {
			const next = await this.iterator.next();
			if (next.done) {
				this.ended = true;
				break;
			}
			const chunk = next.value;
			if (chunk.byteLength > 0) {
				this.pending.push(chunk);
				this.pendingBytes += chunk.byteLength;
			}
		}
	}

	private take(n: number): Uint8Array {
		const out = new Uint8Array(n);
		let offset = 0;
		while (offset < n) {
			const head = this.pending[0] as Uint8Array;
			const slice = Math.min(head.byteLength, n - offset);
			out.set(head.subarray(0, slice), offset);
			offset += slice;
			if (slice === head.byteLength) {
				this.pending.shift();
			} else {
				this.pending[0] = head.subarray(slice);
			}
			this.pendingBytes -= slice;
		}
		return out;
	}

	async readExact(n: number, what: string): Promise<Uint8Array> {
		await this.fill(n);
		if (this.pendingBytes < n) {
			throw new BackupError(
				"corrupt_archive",
				`Truncated tar archive while reading ${what}`,
			);
		}
		return this.take(n);
	}

	async *readStream(n: number, what: string): AsyncGenerator<Uint8Array> {
		let remaining = n;
		while (remaining > 0) {
			await this.fill(1);
			if (this.pendingBytes === 0) {
				throw new BackupError(
					"corrupt_archive",
					`Truncated tar archive while reading ${what}`,
				);
			}
			const size = Math.min(remaining, this.pendingBytes);
			yield this.take(size);
			remaining -= size;
		}
	}

	async skip(n: number, what: string): Promise<void> {
		let remaining = n;
		while (remaining > 0) {
			await this.fill(1);
			if (this.pendingBytes === 0) {
				throw new BackupError(
					"corrupt_archive",
					`Truncated tar archive while skipping ${what}`,
				);
			}
			const size = Math.min(remaining, this.pendingBytes);
			this.take(size);
			remaining -= size;
		}
	}

	get atEnd(): boolean {
		return this.ended && this.pendingBytes === 0;
	}

	/**
	 * Consumes the rest of the stream and requires it to be zero padding. It
	 * must reach EOF: an archive that simply stops after the marker (or that
	 * carries another member/hidden payload) is rejected.
	 */
	async expectZeroToEnd(): Promise<void> {
		for (;;) {
			if (this.pendingBytes === 0) {
				if (this.ended) return;
				await this.fill(1);
				continue;
			}
			const chunk = this.take(this.pendingBytes);
			for (let i = 0; i < chunk.byteLength; i++) {
				if (chunk[i] !== 0) {
					throw new BackupError(
						"corrupt_archive",
						"tar archive has non-zero data after the end-of-archive marker",
					);
				}
			}
		}
	}
}

export interface TarEntry {
	header: TarHeader;
	/** Entry payload; must be consumed (or abandoned) before the next entry. */
	chunks(): AsyncGenerator<Uint8Array>;
}

function verifyHeaderChecksum(block: Uint8Array, what: string): void {
	const stored = parseOctal(block, 148, 8, `${what} checksum`);
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) {
		sum += i >= 148 && i < 156 ? 0x20 : (block[i] as number);
	}
	if (stored !== sum) {
		throw new BackupError(
			"corrupt_archive",
			`tar header checksum mismatch for ${what} (${stored} != ${sum})`,
		);
	}
}

/** Incrementally parses a tar stream, yielding one verified entry at a time. */
export async function* readTar(
	source: AsyncIterable<Uint8Array>,
): AsyncGenerator<TarEntry> {
	const bytes = new ByteSource(source);
	let zeroBlocks = 0;
	let index = 0;

	for (;;) {
		const block = await bytes.readExact(BLOCK, `header #${index}`);
		let allZero = true;
		for (let i = 0; i < BLOCK; i++) {
			if (block[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) {
			zeroBlocks++;
			if (zeroBlocks >= 2) {
				// Drain the decompressed stream to EOF, so a bad gzip CRC or a
				// hidden second member cannot slip past the archive checks.
				await bytes.expectZeroToEnd();
				return;
			}
			continue;
		}
		if (zeroBlocks > 0) {
			throw new BackupError(
				"corrupt_archive",
				"Non-zero tar block after the end-of-archive marker",
			);
		}
		index++;

		const name = parseString(block, 0, NAME_LIMIT);
		const prefix = parseString(block, 345, 155);
		const typeflag = String.fromCharCode(block[156] as number);
		const path = prefix ? `${prefix}/${name}` : name;
		if (!path) {
			throw new BackupError("corrupt_archive", "tar entry without a name");
		}
		if (typeflag !== "0" && typeflag !== "\0" && typeflag !== "5") {
			throw new BackupError(
				"unsupported_entry_type",
				`Unsupported tar entry type ${JSON.stringify(typeflag)} for ${path} (symlinks and special files are never restored)`,
				{ path, typeflag },
			);
		}
		verifyHeaderChecksum(block, path);
		const size = parseOctal(block, 124, 12, `${path} size`);
		const mode = parseOctal(block, 100, 8, `${path} mode`);
		const mtime = parseOctal(block, 136, 12, `${path} mtime`);
		if (typeflag === "5" && size !== 0) {
			throw new BackupError(
				"corrupt_archive",
				`Directory tar entry ${path} has a non-zero size`,
			);
		}
		if (size > MAX_ENTRY_BYTES) {
			throw new BackupError(
				"invalid_format",
				`tar entry ${path} is larger than the ${MAX_ENTRY_BYTES}-byte limit`,
			);
		}
		assertSafeArchivePath(path);

		const header: TarHeader = {
			path,
			size,
			mode,
			mtime,
			type: typeflag === "5" ? "directory" : "file",
		};

		let remaining = size;
		let paddingSkipped = false;
		const padding = (BLOCK - (size % BLOCK)) % BLOCK;
		const skipPadding = async (): Promise<void> => {
			if (paddingSkipped) return;
			paddingSkipped = true;
			if (padding > 0) await bytes.skip(padding, `${path} padding`);
		};

		const entry: TarEntry = {
			header,
			chunks: async function* chunks(): AsyncGenerator<Uint8Array> {
				try {
					for await (const chunk of bytes.readStream(remaining, path)) {
						remaining -= chunk.byteLength;
						yield chunk;
					}
				} finally {
					// A consumer that stops early must not desynchronise the stream.
					await skipPadding();
				}
				await skipPadding();
			},
		};

		yield entry;

		// If the consumer did not drain the entry, drop the rest before the
		// next header; otherwise the next read would start mid-payload.
		if (remaining > 0) await bytes.skip(remaining, `${path} payload`);
		await skipPadding();
		if (bytes.atEnd) {
			throw new BackupError(
				"corrupt_archive",
				"tar archive is missing its end-of-archive marker",
			);
		}
	}
}
