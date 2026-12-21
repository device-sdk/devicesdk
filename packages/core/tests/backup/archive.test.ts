import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	BACKUP_SECRET_FILES,
	BackupError,
	type BackupManifest,
	entriesChecksum,
	kindForArchivePath,
	MAX_BACKUP_BYTES,
	openBackupArchive,
	parseBackupManifest,
	readBackupManifest,
	readTar,
	sha256Hex,
	verifyBackupArchive,
	writeBackupArchive,
} from "../../src/backup/index.js";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

function makeManifest(
	files: {
		path: string;
		data: Uint8Array;
		kind: "script" | "secret" | "sqlite";
	}[],
): { manifest: BackupManifest; files: { path: string; data: Uint8Array }[] } {
	const entries = files.map((file) => ({
		path: file.path,
		kind: file.kind,
		size: file.data.byteLength,
		sha256: sha256Hex(file.data),
		mode: 0o600,
	}));
	return {
		manifest: {
			format: "devicesdk-backup",
			format_version: 1,
			created_at: new Date(NOW).toISOString(),
			created_at_ms: NOW,
			note: null,
			tool: { name: "@devicesdk/server", version: "0.0.0-test" },
			schema: { latest_migration: "0039_test.sql", applied_count: 39 },
			encryption: { enabled: false },
			counts: { projects: 0, devices: 2 },
			totals: {
				files: entries.length,
				bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
			},
			entries,
			entries_sha256: entriesChecksum(entries),
		},
		files: files.map((file) => ({ path: file.path, data: file.data })),
	};
}

function archiveFiles(files: { path: string; data: Uint8Array }[]) {
	return files.map((file) => ({
		path: file.path,
		size: file.data.byteLength,
		mode: 0o600,
		mtime: Math.floor(NOW / 1000),
		open: async function* () {
			yield file.data;
		},
	}));
}

/** A raw tar entry, so tests can build the archives a real writer never emits. */
function rawTarEntry(
	name: string,
	typeflag: string,
	payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
	const block = new Uint8Array(512);
	const write = (offset: number, text: string) => {
		block.set(new TextEncoder().encode(text), offset);
	};
	write(0, name);
	write(100, `${(0o600).toString(8).padStart(7, "0")}\0`);
	write(108, "0000000\0");
	write(116, "0000000\0");
	write(124, `${payload.byteLength.toString(8).padStart(11, "0")}\0`);
	write(136, "00000000000\0");
	block[156] = typeflag.charCodeAt(0);
	write(257, "ustar\0");
	write(263, "00");
	for (let i = 148; i < 156; i++) block[i] = 0x20;
	let sum = 0;
	for (const byte of block) sum += byte;
	write(148, `${sum.toString(8).padStart(6, "0")}\0 `);
	const padding = new Uint8Array((512 - (payload.byteLength % 512)) % 512);
	return Buffer.concat([block, payload, padding]);
}

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "devicesdk-backup-core-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

async function writeArchive(
	name: string,
	passphrase?: string,
	override?: (
		manifest: BackupManifest,
		files: { path: string; data: Uint8Array }[],
	) => {
		manifest: BackupManifest;
		files: { path: string; data: Uint8Array }[];
	},
): Promise<string> {
	const base = makeManifest([
		{
			path: "data/devicesdk.sqlite",
			data: new TextEncoder().encode("SQLite format 3\0fake"),
			kind: "sqlite",
		},
		{
			path: "scripts/u1/p1/d1/v1.js",
			data: new TextEncoder().encode("console.log('hi')"),
			kind: "script",
		},
	]);
	const prepared = override ? override(base.manifest, base.files) : base;
	const path = join(dir, name);
	await writeBackupArchive({
		path,
		manifest: prepared.manifest,
		files: archiveFiles(prepared.files),
		passphrase,
	});
	return path;
}

describe("backup archive roundtrip", () => {
	test("writes and verifies a plain archive", async () => {
		const path = await writeArchive("plain.tar.gz");
		const result = await verifyBackupArchive({ path });
		expect(result.encrypted).toBe(false);
		expect(result.verified).toEqual({
			files: 2,
			bytes: 20 + 17,
		});
		expect(result.manifest.counts).toEqual({ projects: 0, devices: 2 });
		expect(result.manifest.entries.map((entry) => entry.path)).toEqual([
			"data/devicesdk.sqlite",
			"scripts/u1/p1/d1/v1.js",
		]);
	});

	test("encrypts with a passphrase and refuses without one", async () => {
		const path = await writeArchive("enc.tar.gz", "correct horse battery");
		const head = await readFile(path);
		expect(head.subarray(0, 5).toString("utf8")).toBe("DSBK1");

		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "passphrase_required",
		});
		await expect(
			verifyBackupArchive({ path, passphrase: "wrong passphrase" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });

		const ok = await verifyBackupArchive({
			path,
			passphrase: "correct horse battery",
		});
		expect(ok.encrypted).toBe(true);
		expect(ok.verified.files).toBe(2);
	});

	test("detects tampering in the encrypted body", async () => {
		const path = await writeArchive("tamper.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		bytes[80] = (bytes[80] as number) ^ 0xff;
		await writeFile(path, bytes);
		await expect(
			verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });
	});

	test("detects a file that does not match its manifest hash", async () => {
		const path = await writeArchive(
			"mismatch.tar.gz",
			undefined,
			(manifest, files) => {
				manifest.entries[0] = {
					...(manifest.entries[0] as BackupManifest["entries"][number]),
					sha256: "0".repeat(64),
				};
				manifest.entries_sha256 = entriesChecksum(manifest.entries);
				return { manifest, files };
			},
		);
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "checksum_mismatch",
		});
	});

	test("rejects a manifest whose own checksum was not updated", async () => {
		await expect(async () => {
			const { manifest } = makeManifest([
				{
					path: "data/.api-token-secret",
					data: new TextEncoder().encode("secret"),
					kind: "secret",
				},
			]);
			manifest.entries_sha256 = "a".repeat(64);
			parseBackupManifest(manifest);
		}).rejects.toMatchObject({ code: "manifest_checksum_mismatch" });
	});

	test("truncated archives are rejected as corrupt", async () => {
		const path = await writeArchive("trunc.tar.gz");
		const bytes = await readFile(path);
		await writeFile(path, bytes.subarray(0, Math.floor(bytes.length / 2)));
		await expect(verifyBackupArchive({ path })).rejects.toBeInstanceOf(
			BackupError,
		);
	});

	test("recognizes every backed-up server secret file", () => {
		for (const name of BACKUP_SECRET_FILES) {
			expect(kindForArchivePath(`data/${name}`)).toBe("secret");
		}
		expect(kindForArchivePath("data/.ota-signing-key.evil")).toBeNull();
		expect(kindForArchivePath("data/.api-token-secret.bak")).toBeNull();
	});

	test("an unknown file in the manifest is refused", async () => {
		const { manifest, files } = makeManifest([
			{
				path: "data/devicesdk.sqlite",
				data: new TextEncoder().encode("db"),
				kind: "sqlite",
			},
		]);
		manifest.entries.push({
			path: "data/unexpected.txt",
			kind: "secret",
			size: 1,
			sha256: "b".repeat(64),
			mode: 0o600,
		});
		manifest.totals = { files: 2, bytes: 3 };
		manifest.entries_sha256 = "c".repeat(64);
		expect(() => parseBackupManifest(manifest)).toThrow(BackupError);
		expect(files).toHaveLength(1);
	});

	test("a newer format version is refused", async () => {
		const { manifest } = makeManifest([]);
		manifest.format_version = 2;
		expect(() => parseBackupManifest(manifest)).toThrow(/newer than/);
	});

	test("paths with traversal segments are refused", async () => {
		for (const path of [
			"../evil",
			"/etc/passwd",
			"data/../evil",
			"a\\b",
			"data//x",
		]) {
			const { manifest } = makeManifest([]);
			manifest.entries = [
				{
					path,
					kind: "secret",
					size: 0,
					sha256: "d".repeat(64),
					mode: 0o600,
				},
			];
			manifest.totals = { files: 1, bytes: 0 };
			manifest.entries_sha256 = entriesChecksum(manifest.entries);
			expect(() => parseBackupManifest(manifest)).toThrow(BackupError);
		}
	});
});

describe("tar parser hardening", () => {
	async function archiveFromRaw(
		raw: Uint8Array,
		manifest: BackupManifest,
	): Promise<string> {
		const manifestBlock = rawTarEntry(
			"manifest.json",
			"0",
			new TextEncoder().encode(JSON.stringify(manifest)),
		);
		const tail = new Uint8Array(1024);
		const path = join(dir, `raw-${crypto.randomUUID()}.tar.gz`);
		await writeFile(path, gzipSync(Buffer.concat([manifestBlock, raw, tail])));
		return path;
	}

	test("rejects absolute and traversal paths inside the tar", async () => {
		const { manifest } = makeManifest([]);
		for (const name of [
			"../evil.js",
			"/tmp/evil.js",
			"scripts/a/../../evil.js",
		]) {
			const raw = rawTarEntry(name, "0", new TextEncoder().encode("x"));
			const path = await archiveFromRaw(raw, manifest);
			await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
				code: "unsafe_path",
			});
		}
	});

	test("rejects symlink entries", async () => {
		const { manifest } = makeManifest([]);
		const raw = rawTarEntry("data/devicesdk.sqlite", "2");
		const path = await archiveFromRaw(raw, manifest);
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "unsupported_entry_type",
		});
	});

	test("rejects entries the manifest does not list", async () => {
		const { manifest } = makeManifest([]);
		const raw = rawTarEntry(
			"data/devicesdk.sqlite",
			"0",
			new Uint8Array([1, 2, 3]),
		);
		const path = await archiveFromRaw(raw, manifest);
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "manifest_mismatch",
		});
	});

	test("rejects a header with a bad checksum", async () => {
		const { manifest } = makeManifest([]);
		const header = rawTarEntry("data/devicesdk.sqlite", "0");
		header[148] = 0x30; // corrupt the stored checksum
		header[149] = 0x30;
		const manifestBlock = rawTarEntry(
			"manifest.json",
			"0",
			new TextEncoder().encode(JSON.stringify(manifest)),
		);
		const path = join(dir, "bad-checksum.tar.gz");
		await writeFile(
			path,
			gzipSync(Buffer.concat([manifestBlock, header, new Uint8Array(1024)])),
		);
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "corrupt_archive",
		});
	});

	test("reads long paths through the ustar prefix field", async () => {
		const longPath = `scripts/${"a".repeat(40)}/${"b".repeat(40)}/d/${"c".repeat(40)}.js`;
		const { manifest, files } = makeManifest([
			{ path: longPath, data: new TextEncoder().encode("x"), kind: "script" },
		]);
		const path = join(dir, "long.tar.gz");
		await writeBackupArchive({ path, manifest, files: archiveFiles(files) });
		const opened = await verifyBackupArchive({ path });
		expect(opened.manifest.entries[0]?.path).toBe(longPath);
	});

	test("parses multiple entries in order", async () => {
		const path = await writeArchive("order.tar.gz");
		const { openBackupArchive } = await import("../../src/backup/index.js");
		const opened = await openBackupArchive({ path });
		const seen: string[] = [];
		for await (const entry of opened.entries) {
			seen.push(entry.header.path);
			// deliberately do not consume the payload: the parser must skip it
		}
		expect(seen).toEqual(["data/devicesdk.sqlite", "scripts/u1/p1/d1/v1.js"]);
	});

	test("readTar can be iterated directly", async () => {
		const path = await writeArchive("direct.tar.gz");
		const { createReadStream } = await import("node:fs");
		const { createGunzip } = await import("node:zlib");
		const stream = createReadStream(path).pipe(createGunzip());
		const names: string[] = [];
		for await (const entry of readTar(
			stream as unknown as AsyncIterable<Uint8Array>,
		)) {
			names.push(entry.header.path);
			for await (const _chunk of entry.chunks()) {
				// drain
			}
		}
		expect(names).toEqual([
			"manifest.json",
			"data/devicesdk.sqlite",
			"scripts/u1/p1/d1/v1.js",
		]);
	});
});

describe("container integrity (plans/016 F6.1 review)", () => {
	/**
	 * Incompressible payload so the *ciphertext* spans several 64 KiB buffers:
	 * the GCM tag must be checked after the last buffer, not when gzip ends.
	 */
	function bigFiles() {
		return [
			{
				path: "data/devicesdk.sqlite",
				data: new Uint8Array(randomBytes(400_000)),
				kind: "sqlite" as const,
			},
			{
				path: "scripts/u1/p1/d1/v1.js",
				data: new TextEncoder().encode("x".repeat(5000)),
				kind: "script" as const,
			},
		];
	}

	async function bigArchive(
		name: string,
		passphrase?: string,
	): Promise<string> {
		const base = makeManifest(bigFiles());
		const path = join(dir, name);
		await writeBackupArchive({
			path,
			manifest: base.manifest,
			files: archiveFiles(base.files),
			passphrase,
		});
		return path;
	}

	test("a tampered GCM tag is rejected even when the payload is fine", async () => {
		const path = await bigArchive("tag.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		// Flip a bit in the trailing authentication tag only.
		bytes[bytes.length - 1] = (bytes[bytes.length - 1] as number) ^ 0x01;
		await writeFile(path, bytes);
		await expect(
			verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });
	});

	test("a tampered final ciphertext byte is rejected", async () => {
		const path = await bigArchive("tail.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		const index = bytes.length - 17;
		bytes[index] = (bytes[index] as number) ^ 0xff;
		await writeFile(path, bytes);
		await expect(
			verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });
	});

	test("a tampered header (AAD) is rejected", async () => {
		const path = await bigArchive("aad.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		// IV lives at offset 32..43 and is authenticated as AAD.
		bytes[40] = (bytes[40] as number) ^ 0xff;
		await writeFile(path, bytes);
		await expect(
			verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
		).rejects.toMatchObject({ code: "passphrase_failed" });
	});

	test("a truncated encrypted archive is rejected", async () => {
		const path = await bigArchive("short.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		await writeFile(path, bytes.subarray(0, bytes.length - 5));
		await expect(
			verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
		).rejects.toBeInstanceOf(BackupError);
	});

	test("trailing zero padding is accepted, trailing data is not", async () => {
		const path = await bigArchive("pad.tar.gz");
		const plain = gunzipSync(await readFile(path));
		const padded = join(dir, "padded.tar.gz");
		await writeFile(
			padded,
			gzipSync(Buffer.concat([plain, new Uint8Array(4096)])),
		);
		await expect(verifyBackupArchive({ path: padded })).resolves.toBeTruthy();

		const trailing = join(dir, "trailing.tar.gz");
		await writeFile(
			trailing,
			gzipSync(Buffer.concat([plain, new Uint8Array(512).fill(0xff)])),
		);
		await expect(verifyBackupArchive({ path: trailing })).rejects.toMatchObject(
			{ code: "corrupt_archive" },
		);
	});

	test("an archive without the end-of-archive marker is rejected", async () => {
		const path = await bigArchive("noend.tar.gz");
		const plain = gunzipSync(await readFile(path));
		const stripped = join(dir, "noend2.tar.gz");
		await writeFile(stripped, gzipSync(plain.subarray(0, plain.length - 1024)));
		await expect(verifyBackupArchive({ path: stripped })).rejects.toMatchObject(
			{ code: "corrupt_archive" },
		);
	});
});

describe("manifest limits and metadata", () => {
	test("missing_files is carried through and path-validated", () => {
		const { manifest } = makeManifest([
			{
				path: "data/.api-token-secret",
				data: new TextEncoder().encode("secret"),
				kind: "secret",
			},
		]);
		manifest.missing_files = ["scripts/u/p/d/gone.js"];
		const parsed = parseBackupManifest(manifest);
		expect(parsed.missing_files).toEqual(["scripts/u/p/d/gone.js"]);

		manifest.missing_files = ["../../etc/passwd"];
		expect(() => parseBackupManifest(manifest)).toThrow(BackupError);
	});

	test("a manifest above the byte limit is refused", () => {
		const { manifest } = makeManifest([]);
		manifest.entries = [
			{
				path: "data/devicesdk.sqlite",
				kind: "sqlite",
				size: MAX_BACKUP_BYTES + 1,
				sha256: "a".repeat(64),
				mode: 0o600,
			},
		];
		manifest.totals = { files: 1, bytes: MAX_BACKUP_BYTES + 1 };
		manifest.entries_sha256 = entriesChecksum(manifest.entries);
		expect(() => parseBackupManifest(manifest)).toThrow(/byte limit/);
	});

	test("a corrupted gzip trailer (CRC) is rejected", async () => {
		const base = makeManifest([
			{
				path: "data/.api-token-secret",
				data: new TextEncoder().encode("secret"),
				kind: "secret",
			},
		]);
		const path = join(dir, "crc.tar.gz");
		await writeBackupArchive({
			path,
			manifest: base.manifest,
			files: archiveFiles(base.files),
		});
		const bytes = await readFile(path);
		// Last 8 bytes are the gzip CRC + size trailer.
		bytes[bytes.length - 6] = (bytes[bytes.length - 6] as number) ^ 0xff;
		await writeFile(path, bytes);
		await expect(verifyBackupArchive({ path })).rejects.toMatchObject({
			code: "corrupt_archive",
		});
	});
});

describe("large archives never hang on early close (F6.1 verification)", () => {
	/** > 2 MiB of incompressible data so the pump sits behind backpressure. */
	async function hugeArchive(
		name: string,
		passphrase?: string,
	): Promise<string> {
		const data = new Uint8Array(randomBytes(3 * 1024 * 1024));
		const entries = [
			{
				path: "data/devicesdk.sqlite",
				kind: "sqlite" as const,
				size: data.byteLength,
				sha256: sha256Hex(data),
				mode: 0o600,
			},
		];
		const base = makeManifest([]);
		const path = join(dir, name);
		await writeBackupArchive({
			path,
			manifest: {
				...base.manifest,
				encryption: { enabled: Boolean(passphrase) },
				entries,
				totals: { files: 1, bytes: data.byteLength },
				entries_sha256: entriesChecksum(entries),
			},
			files: [
				{
					path: "data/devicesdk.sqlite",
					size: data.byteLength,
					mode: 0o600,
					mtime: Math.floor(NOW / 1000),
					open: async function* () {
						yield data;
					},
				},
			],
			passphrase,
		});
		return path;
	}

	async function within<T>(
		promise: Promise<T>,
		label: string,
		ms = 4000,
	): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
		});
		try {
			return await Promise.race([promise, timeout]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	test(
		"readBackupManifest returns instead of hanging behind backpressure",
		{ timeout: 30_000 },
		async () => {
			const plain = await hugeArchive("huge-plain.tar.gz");
			const encrypted = await hugeArchive("huge-enc.tar.gz", "passphrase-1234");

			const manifest = await within(
				readBackupManifest({ path: plain }),
				"plain manifest",
			);
			expect(manifest.manifest.totals.bytes).toBe(3 * 1024 * 1024);

			const sealed = await within(
				readBackupManifest({ path: encrypted, passphrase: "passphrase-1234" }),
				"encrypted manifest",
			);
			expect(sealed.encrypted).toBe(true);
		},
	);

	test(
		"a consumer that stops mid-stream does not hang verify or close",
		{ timeout: 30_000 },
		async () => {
			for (const [path, passphrase] of [
				[await hugeArchive("huge-abort.tar.gz"), undefined],
				[
					await hugeArchive("huge-abort-enc.tar.gz", "passphrase-1234"),
					"passphrase-1234",
				],
			] as const) {
				await expect(
					within(
						verifyBackupArchive({
							path,
							passphrase,
							onEntry: async () => {
								throw new Error("consumer gave up");
							},
						}),
						"aborted verify",
					),
				).rejects.toThrow(/consumer gave up/);
			}
		},
	);

	test(
		"close() finishes well before its 2 s safety bound",
		{ timeout: 30_000 },
		async () => {
			const path = await hugeArchive("huge-close.tar.gz", "passphrase-1234");
			const opened = await openBackupArchive({
				path,
				passphrase: "passphrase-1234",
			});
			// A wedged stream would only stop at the 2 s cap; a healthy one closes
			// in milliseconds, so the margin proves the cap is not doing the work.
			const started = performance.now();
			await within(opened.close(), "first close", 2000);
			await within(opened.close(), "second close", 2000);
			const elapsed = performance.now() - started;
			expect(elapsed).toBeLessThan(1000);
		},
	);
});

describe("hostile KDF parameters (F6.1 verification)", () => {
	test("an archive asking for more scrypt memory is rejected, not attempted", async () => {
		const path = await writeArchive("kdf.tar.gz", "passphrase-1234");
		const bytes = await readFile(path);
		// Raise log2(N) from 15 to 20: 128 * 2^20 * 8 = 1 GiB, above the 128 MiB
		// ceiling. The header is authenticated as AAD, so decryption would fail
		// anyway; the point is that key derivation refuses before allocating.
		bytes[7] = 20;
		await writeFile(path, bytes);
		await expect(
			readBackupManifest({ path, passphrase: "passphrase-1234" }),
		).rejects.toMatchObject({ code: "invalid_format" });
	});
});

describe("authentic encrypted archives report their real defect", () => {
	/** Wraps arbitrary gzip bytes in a valid DSBK1 envelope (correct tag). */
	function encryptGzip(plainGz: Buffer, passphrase: string): Buffer {
		const salt = randomBytes(16);
		const iv = randomBytes(12);
		const header = new Uint8Array(60);
		header.set(new TextEncoder().encode("DSBK1"), 0);
		header[5] = 1;
		header[6] = 1;
		header[7] = 15;
		const view = new DataView(header.buffer);
		view.setUint32(8, 8, false);
		view.setUint32(12, 1, false);
		header.set(salt, 16);
		header.set(iv, 32);
		const key = scryptSync(passphrase, salt, 32, {
			N: 1 << 15,
			r: 8,
			p: 1,
			maxmem: 128 * 1024 * 1024,
		});
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		cipher.setAAD(header);
		const body = Buffer.concat([cipher.update(plainGz), cipher.final()]);
		return Buffer.concat([header, body, cipher.getAuthTag()]);
	}

	async function sealedTar(name: string, extra: Uint8Array): Promise<string> {
		const { manifest } = makeManifest([]);
		const head = rawTarEntry(
			"manifest.json",
			"0",
			new TextEncoder().encode(JSON.stringify(manifest)),
		);
		const path = join(dir, name);
		await writeFile(
			path,
			encryptGzip(
				gzipSync(Buffer.concat([head, extra, new Uint8Array(1024)])),
				"passphrase-1234",
			),
		);
		return path;
	}

	test(
		"a symlink entry inside a correctly sealed archive is not a passphrase error",
		{ timeout: 30_000 },
		async () => {
			const path = await sealedTar(
				"sealed-symlink.tar.gz",
				rawTarEntry("data/devicesdk.sqlite", "2"),
			);
			await expect(
				verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
			).rejects.toMatchObject({ code: "unsupported_entry_type" });
		},
	);

	test(
		"a corrupt tar header inside a correctly sealed archive is corrupt_archive",
		{ timeout: 30_000 },
		async () => {
			const header = rawTarEntry(
				"data/devicesdk.sqlite",
				"0",
				new Uint8Array([1]),
			);
			header[148] = 0x30;
			header[149] = 0x30;
			const path = await sealedTar("sealed-badheader.tar.gz", header);
			await expect(
				verifyBackupArchive({ path, passphrase: "passphrase-1234" }),
			).rejects.toMatchObject({ code: "corrupt_archive" });
		},
	);
});

describe("scrypt parameter policy", () => {
	function sealedHeader(logN: number, r: number, p: number): Buffer {
		const header = new Uint8Array(60);
		header.set(new TextEncoder().encode("DSBK1"), 0);
		header[5] = 1;
		header[6] = 1;
		header[7] = logN;
		const view = new DataView(header.buffer);
		view.setUint32(8, r, false);
		view.setUint32(12, p, false);
		return Buffer.concat([
			Buffer.from(header),
			new Uint8Array(32), // ciphertext
			new Uint8Array(16), // tag
		]);
	}

	async function classify(name: string, logN: number, r: number, p: number) {
		const path = join(dir, name);
		await writeFile(path, sealedHeader(logN, r, p));
		try {
			await readBackupManifest({ path, passphrase: "x" });
			return "accepted";
		} catch (error) {
			return (error as BackupError).code;
		}
	}

	test(
		"accepted pairs reach decryption, rejected pairs are refused with a typed error",
		{ timeout: 30_000 },
		async () => {
			// Accepted (<= 128 MiB of scrypt memory, cheap to derive).
			expect(await classify("kdf-15-8-1.tar.gz", 15, 8, 1)).toBe(
				"passphrase_failed",
			);
			expect(await classify("kdf-10-1-1.tar.gz", 10, 1, 1)).toBe(
				"passphrase_failed",
			);
			expect(await classify("kdf-12-16-1.tar.gz", 12, 16, 1)).toBe(
				"passphrase_failed",
			);
			// Rejected before any allocation.
			for (const [logN, r, p] of [
				[9, 8, 1],
				[21, 8, 1],
				[15, 0, 1],
				[15, 33, 1],
				[15, 8, 0],
				[15, 8, 17],
				[19, 8, 1], // 512 MiB
				[18, 16, 1], // 512 MiB
			] as const) {
				expect({
					logN,
					r,
					p,
					code: await classify(`kdf-${logN}-${r}-${p}.tar.gz`, logN, r, p),
				}).toEqual({ logN, r, p, code: "invalid_format" });
			}
		},
	);
});
