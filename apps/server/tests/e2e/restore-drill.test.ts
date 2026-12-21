import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../../..");

interface DrillResult {
	ok: boolean;
	checks: string[];
	backupId: string;
	backupSha256: string;
	archiveFiles: number;
	archiveBytes: number;
	runDirRemoved: boolean;
}

/**
 * Full backup -> offline restore drill against two real disposable server
 * processes (plans/016 F6.1). `scripts/restore-drill.ts` is the operator-facing
 * command; this e2e test runs that exact entrypoint.
 */
describe("backup and offline restore drill", () => {
	test("restores credentials, secret env vars, OTA/TLS trust, scripts, KV and device runtime", async () => {
		const proc = Bun.spawn(
			[
				process.execPath,
				join(REPO_ROOT, "scripts/restore-drill.ts"),
				"--quiet",
			],
			{
				cwd: REPO_ROOT,
				stdout: "pipe",
				stderr: "pipe",
				stdin: "ignore",
			},
		);
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		if (exitCode !== 0) {
			throw new Error(
				`restore drill exited ${exitCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
			);
		}
		const result = JSON.parse(stdout) as DrillResult;
		expect(result.ok).toBe(true);
		expect(result.runDirRemoved).toBe(true);
		expect(result.checks).toEqual(
			expect.arrayContaining([
				"source-seeded",
				"backup-archive-verified",
				"source-equals-archive",
				"negative-cases-rejected",
				"dry-run-write-free",
				"restored-files-and-db-verified",
				"api-tokens-restored",
				"env-secrets-hidden-and-encrypted",
				"ota-keys-trust-signatures-restored",
				"tls-identity-and-chain-restored",
				"scripts-and-versions-restored",
				"kv-restored",
				"restored-device-env-probe",
				"restored-device-kv-read",
				"restored-device-reconnect-old-credentials",
			]),
		);
		expect(result.checks).toHaveLength(15);
		expect(result.archiveFiles).toBeGreaterThan(0);
		expect(result.archiveBytes).toBeGreaterThan(0);
	}, 120_000);
});
