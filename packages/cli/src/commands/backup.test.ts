import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	entriesChecksum,
	sha256Hex,
	writeBackupArchive,
} from "@devicesdk/core/backup";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	backupCreate,
	backupDownload,
	backupList,
	backupRun,
	backupVerify,
} from "./backup.js";

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("test-token"),
}));

const api = {
	createBackup: vi.fn(),
	listBackups: vi.fn(),
	downloadBackup: vi.fn(),
	runDailyBackup: vi.fn(),
};

vi.mock("../api.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../api.js")>();
	return {
		...original,
		createBackup: (...args: Parameters<typeof original.createBackup>) =>
			api.createBackup(...args),
		listBackups: (...args: Parameters<typeof original.listBackups>) =>
			api.listBackups(...args),
		downloadBackup: (...args: Parameters<typeof original.downloadBackup>) =>
			api.downloadBackup(...args),
		runDailyBackup: (...args: Parameters<typeof original.runDailyBackup>) =>
			api.runDailyBackup(...args),
	};
});

const metadata = {
	id: "backup-20261213T120000Z-0123456789ab",
	file: "backups/backup-20261213T120000Z-0123456789ab.tar.gz",
	size: 1024,
	sha256: "a".repeat(64),
	created_at: "2026-12-13T12:00:00.000Z",
	created_at_ms: 1765627200000,
	encrypted: false,
	format_version: 1,
	note: null,
	schema: {
		latest_migration: "0039_add_device_entity_states.sql",
		applied_count: 39,
	},
	counts: { projects: 1, devices: 2 },
	totals: { files: 4, bytes: 900 },
};

let stdout: string[];

beforeEach(() => {
	vi.clearAllMocks();
	stdout = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
		stdout.push(String(chunk));
		return true;
	}) as never);
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function envelope(): Record<string, unknown> {
	const line = stdout.find((output) => output.trim().startsWith("{"));
	if (!line) throw new Error("no JSON envelope written");
	return JSON.parse(line.trim()) as Record<string, unknown>;
}

describe("devicesdk backup", () => {
	it("create prints the archive metadata", async () => {
		api.createBackup.mockResolvedValue(metadata);
		await backupCreate({ json: true });
		expect(api.createBackup).toHaveBeenCalledWith("test-token", {
			passphrase: undefined,
			note: undefined,
		});
		const body = envelope();
		expect(body).toMatchObject({ ok: true });
		expect(typeof body.command).toBe("string");
		expect((body.data as { backup: typeof metadata }).backup.id).toBe(
			metadata.id,
		);
	});

	it("create sends the passphrase and note", async () => {
		api.createBackup.mockResolvedValue({ ...metadata, encrypted: true });
		const dir = mkdtempSync(join(tmpdir(), "dsdk-cli-backup-"));
		const passFile = join(dir, "pass.txt");
		writeFileSync(passFile, "a long enough passphrase\n", { mode: 0o600 });
		try {
			await backupCreate({
				json: true,
				passphraseFile: passFile,
				note: "off-site",
			});
			expect(api.createBackup).toHaveBeenCalledWith("test-token", {
				passphrase: "a long enough passphrase",
				note: "off-site",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("create surfaces passphrase_required as a structured JSON error with a hint", async () => {
		const { DeviceSDKApiError } = await import("../api.js");
		const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
			code?: number,
		) => {
			throw new Error(`exit:${code ?? 0}`);
		}) as never);
		api.createBackup.mockRejectedValue(
			new DeviceSDKApiError(
				"This server has OTA signing keys. A backup that copies them must be encrypted: pass a passphrase (min 12 chars).",
				400,
				"passphrase_required",
			),
		);
		await expect(backupCreate({ json: true })).rejects.toThrow(/exit:1/);
		expect(exitSpy).toHaveBeenCalledWith(1);
		expect(envelope()).toMatchObject({
			ok: false,
			error: {
				code: "passphrase_required",
				hint: expect.stringContaining("--passphrase-file"),
			},
		});
	});

	it("run fails when a copy failed", async () => {
		const copy = { target: "s3", backup_id: null, at: null, error: null };
		const daily = { error: null, copies: [copy] };
		api.runDailyBackup.mockResolvedValue(daily);
		await backupRun({ json: true });
		expect(envelope()).toMatchObject({ ok: true, data: { daily } });

		stdout = [];
		vi.spyOn(process, "exit").mockImplementation(((code: number) => {
			throw new Error(`exit ${code}`);
		}) as never);
		api.runDailyBackup.mockResolvedValue({
			...daily,
			copies: [{ ...copy, error: "AccessDenied" }],
		});
		await expect(backupRun({ json: true })).rejects.toThrow("exit 1");
		expect(envelope()).toMatchObject({
			ok: false,
			error: { code: "backup_failed" },
		});
	});

	it("list prints newest-first items", async () => {
		api.listBackups.mockResolvedValue({
			items: [metadata],
			count: 1,
			keep: 10,
		});
		await backupList({ json: true });
		const body = envelope();
		expect((body.data as { count: number }).count).toBe(1);
	});

	it("download defaults to <id>.tar.gz and reports the hash", async () => {
		api.downloadBackup.mockImplementation(async (_token, id) => ({
			path: `${id}.tar.gz`,
			size: 10,
			sha256: "b".repeat(64),
		}));
		await backupDownload(metadata.id, { json: true });
		expect(api.downloadBackup).toHaveBeenCalledWith(
			"test-token",
			metadata.id,
			`${metadata.id}.tar.gz`,
		);
	});

	it("download refuses --out - with --json, before it downloads", async () => {
		await expect(
			backupDownload(metadata.id, { json: true, out: "-" }),
		).rejects.toThrow();
		expect(api.downloadBackup).not.toHaveBeenCalled();
		expect(envelope()).toMatchObject({
			ok: false,
			error: { code: "invalid_options" },
		});
	});

	it("verify accepts a real archive built by the server format", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dsdk-cli-verify-"));
		const data = new TextEncoder().encode("console.log(1)");
		const entries = [
			{
				path: "scripts/u/p/d/v1.js",
				kind: "script" as const,
				size: data.byteLength,
				sha256: sha256Hex(data),
				mode: 0o600,
			},
		];
		const path = join(dir, "ok.tar.gz");
		try {
			await writeBackupArchive({
				path,
				manifest: {
					format: "devicesdk-backup",
					format_version: 1,
					created_at: new Date().toISOString(),
					created_at_ms: Date.now(),
					note: null,
					tool: { name: "@devicesdk/server", version: "0.5.3" },
					schema: { latest_migration: null, applied_count: 0 },
					encryption: { enabled: false },
					counts: {},
					totals: { files: 1, bytes: data.byteLength },
					entries,
					entries_sha256: entriesChecksum(entries),
				},
				files: [
					{
						path: "scripts/u/p/d/v1.js",
						size: data.byteLength,
						mode: 0o600,
						mtime: Math.floor(Date.now() / 1000),
						open: async function* () {
							yield data;
						},
					},
				],
			});
			await backupVerify(path, { json: true });
			const body = envelope();
			expect(body.ok).toBe(true);
			expect(
				(body.data as { verified: { files: number } }).verified.files,
			).toBe(1);

			// Flip a byte inside the gzip payload: verification must fail and the
			// command must exit non-zero with a stable code.
			const bytes = readFileSync(path);
			bytes[Math.floor(bytes.length / 2)] ^= 0xff;
			writeFileSync(path, bytes);
			const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
				code?: number,
			) => {
				throw new Error(`exit:${code ?? 0}`);
			}) as never);
			await expect(backupVerify(path, { json: true })).rejects.toThrow(
				/exit:1/,
			);
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("backup id validation", () => {
	it("refuses an id that could escape the output filename", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
			code?: number,
		) => {
			throw new Error(`exit:${code ?? 0}`);
		}) as never);
		for (const id of ["..", "../../devicesdk.sqlite", "backup-2026/evil"]) {
			await expect(backupDownload(id, { json: true })).rejects.toThrow(
				/exit:1/,
			);
		}
		expect(api.downloadBackup).not.toHaveBeenCalled();
		expect(exitSpy).toHaveBeenCalledWith(1);
	});
});
