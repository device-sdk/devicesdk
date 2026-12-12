import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TypeScript from "typescript";

type TsModule = typeof TypeScript;

export interface TypecheckDiagnostic {
	file: string;
	line: number;
	column: number;
	code: number;
	message: string;
}

export type TypecheckSkipReason =
	| "disabled"
	| "no_tsconfig"
	| "typescript_not_installed";

export interface TypecheckResult {
	skipped: boolean;
	reason?: TypecheckSkipReason;
	tsconfig?: string;
	/** Absolute path of the resolved `typescript` package entry, when used. */
	typescriptPath?: string;
	diagnostics: TypecheckDiagnostic[];
	errorCount: number;
}

export interface TypecheckOptions {
	/** Directory that contains the user's `devicesdk.ts` (and tsconfig). */
	configDir: string;
	/** Skip entirely (`--skip-typecheck`). */
	skip?: boolean;
}

/**
 * Resolves `typescript` from the *user's project*: `require.resolve` walks up
 * from the directory containing `devicesdk.ts` through every ancestor
 * `node_modules` (so a workspace root or an installed CLI can provide it), never
 * from the CLI's own dependency tree. Run from the project root for the most
 * predictable result.
 */
export function resolveTypeScript(
	configDir: string,
): { module: TsModule; path: string } | null {
	try {
		const require = createRequire(
			path.join(configDir, "__devicesdk_resolve.cjs"),
		);
		const resolved = require.resolve("typescript");
		return { module: require(resolved) as TsModule, path: resolved };
	} catch {
		return null;
	}
}

function toDiagnostic(
	ts: TsModule,
	d: TypeScript.Diagnostic,
): TypecheckDiagnostic {
	const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
	if (!d.file || d.start === undefined) {
		return { file: "", line: 0, column: 0, code: d.code, message };
	}
	const pos = d.file.getLineAndCharacterOfPosition(d.start);
	return {
		file: d.file.fileName,
		line: pos.line + 1,
		column: pos.character + 1,
		code: d.code,
		message,
	};
}

/**
 * Runs `tsc --noEmit`-equivalent diagnostics for the project using the
 * project's own TypeScript. The server only parses uploaded bundles; this is
 * the type-level gate before an upload.
 */
export async function runProjectTypecheck(
	options: TypecheckOptions,
): Promise<TypecheckResult> {
	const { configDir } = options;
	if (options.skip) {
		return {
			skipped: true,
			reason: "disabled",
			diagnostics: [],
			errorCount: 0,
		};
	}

	const tsconfig = path.join(configDir, "tsconfig.json");
	if (!fs.existsSync(tsconfig)) {
		return {
			skipped: true,
			reason: "no_tsconfig",
			tsconfig,
			diagnostics: [],
			errorCount: 0,
		};
	}

	const resolved = resolveTypeScript(configDir);
	if (!resolved) {
		return {
			skipped: true,
			reason: "typescript_not_installed",
			tsconfig,
			diagnostics: [],
			errorCount: 0,
		};
	}
	const ts = resolved.module;

	const configDiagnostics: TypeScript.Diagnostic[] = [];
	const parsed = ts.getParsedCommandLineOfConfigFile(
		tsconfig,
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic: (d) => configDiagnostics.push(d),
		},
	);

	if (!parsed) {
		const diagnostics = configDiagnostics
			.filter((d) => d.category === ts.DiagnosticCategory.Error)
			.map((d) => toDiagnostic(ts, d));
		return {
			skipped: false,
			tsconfig,
			typescriptPath: resolved.path,
			diagnostics,
			errorCount: diagnostics.length,
		};
	}

	const program = ts.createProgram({
		rootNames: parsed.fileNames,
		options: parsed.options,
		projectReferences: parsed.projectReferences,
	});
	// parsed.errors also carries tsconfig/option errors that do not appear in
	// the program diagnostics (unknown compiler options, bad include patterns).
	const all = [
		...configDiagnostics,
		...parsed.errors,
		...ts.getPreEmitDiagnostics(program),
	];
	const diagnostics = all
		.filter((d) => d.category === ts.DiagnosticCategory.Error)
		.map((d) => toDiagnostic(ts, d));

	return {
		skipped: false,
		tsconfig,
		typescriptPath: resolved.path,
		diagnostics,
		errorCount: diagnostics.length,
	};
}

/** Human-readable `file:line:column TSxxxx: message` lines. */
export function formatTypecheckDiagnostics(
	diagnostics: TypecheckDiagnostic[],
	opts: { cwd?: string } = {},
): string[] {
	const cwd = opts.cwd ?? process.cwd();
	return diagnostics.map((d) => {
		const file = d.file ? path.relative(cwd, d.file) || d.file : "(tsconfig)";
		const position = d.line > 0 ? `:${d.line}:${d.column}` : "";
		return `${file}${position} TS${d.code}: ${d.message}`;
	});
}

/** One-line explanation for skipped checks, or null when typecheck ran. */
export function typecheckSkipMessage(result: TypecheckResult): string | null {
	if (!result.skipped || result.reason === "disabled") return null;
	if (result.reason === "no_tsconfig") {
		return `Typecheck skipped: no tsconfig.json at ${result.tsconfig}. Run \`devicesdk init\` or add one, or pass --skip-typecheck.`;
	}
	return "Typecheck skipped: the project has no `typescript` installed (add it as a devDependency, or pass --skip-typecheck).";
}
