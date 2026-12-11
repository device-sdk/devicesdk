import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	formatTypecheckDiagnostics,
	resolveTypeScript,
	runProjectTypecheck,
	typecheckSkipMessage,
} from "./typecheck.js";

const require = createRequire(import.meta.url);
const tempDirs: string[] = [];

async function makeProject(): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "devicesdk-typecheck-"));
	tempDirs.push(dir);
	return dir;
}

/** Links the repo's typescript into the fixture so resolution is realistic. */
async function linkTypeScript(dir: string): Promise<void> {
	const pkg = path.dirname(require.resolve("typescript/package.json"));
	await fs.mkdir(path.join(dir, "node_modules"), { recursive: true });
	await fs.symlink(pkg, path.join(dir, "node_modules", "typescript"), "dir");
}

async function writeProject(
	dir: string,
	files: Record<string, string>,
): Promise<void> {
	for (const [relative, content] of Object.entries(files)) {
		const target = path.join(dir, relative);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, content);
	}
}

const TSCONFIG = JSON.stringify({
	compilerOptions: {
		target: "ES2022",
		module: "ESNext",
		moduleResolution: "bundler",
		strict: true,
		noEmit: true,
		skipLibCheck: true,
	},
	include: ["src/**/*.ts"],
});

afterEach(async () => {
	await Promise.all(
		tempDirs
			.splice(0)
			.map((dir) => fs.rm(dir, { recursive: true, force: true })),
	);
});

describe("runProjectTypecheck", () => {
	it("skips when disabled or when there is no tsconfig", async () => {
		const dir = await makeProject();
		await expect(
			runProjectTypecheck({ configDir: dir, skip: true }),
		).resolves.toMatchObject({ skipped: true, reason: "disabled" });

		const noConfig = await runProjectTypecheck({ configDir: dir });
		expect(noConfig).toMatchObject({ skipped: true, reason: "no_tsconfig" });
		expect(typecheckSkipMessage(noConfig)).toContain("no tsconfig.json");
	});

	it("skips with a warning when the project has no typescript", async () => {
		const dir = await makeProject();
		await writeProject(dir, { "tsconfig.json": TSCONFIG });
		expect(resolveTypeScript(dir)).toBeNull();
		const result = await runProjectTypecheck({ configDir: dir });
		expect(result).toMatchObject({
			skipped: true,
			reason: "typescript_not_installed",
			errorCount: 0,
		});
		expect(typecheckSkipMessage(result)).toContain("no `typescript`");
	});

	it("passes a valid project", async () => {
		const dir = await makeProject();
		await linkTypeScript(dir);
		await writeProject(dir, {
			"tsconfig.json": TSCONFIG,
			"src/ok.ts": "export const reading: number = 21.5;\n",
		});

		const result = await runProjectTypecheck({ configDir: dir });
		expect(result.skipped).toBe(false);
		expect(result.errorCount).toBe(0);
		expect(result.diagnostics).toEqual([]);
	});

	it("reports file:line:column and the TS code for real errors", async () => {
		const dir = await makeProject();
		await linkTypeScript(dir);
		await writeProject(dir, {
			"tsconfig.json": TSCONFIG,
			"src/bad.ts": 'const reading: number = "not a number";\n',
		});

		const result = await runProjectTypecheck({ configDir: dir });
		expect(result.errorCount).toBe(1);
		const [diagnostic] = result.diagnostics;
		expect(diagnostic.file.endsWith("bad.ts")).toBe(true);
		expect(diagnostic.line).toBe(1);
		expect(diagnostic.column).toBeGreaterThan(0);
		expect(diagnostic.code).toBe(2322);
		expect(diagnostic.message).toContain("not assignable");

		const [line] = formatTypecheckDiagnostics(result.diagnostics, { cwd: dir });
		expect(line).toContain("src/bad.ts:1:");
		expect(line).toContain("TS2322:");
	});
});
