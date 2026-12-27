import { isBuiltin } from "node:module";
import { JS_IDENTIFIER_REGEX } from "./consts";
import { SCRIPT_MODULE_NAMES } from "./scriptModules";

export interface ScriptDiagnostic {
	message: string;
	/** 1-based position in the uploaded source, when the problem has one. */
	line?: number;
	column?: number;
}

export interface ValidationResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
	/** The same errors with their position, for editors. */
	diagnostics: ScriptDiagnostic[];
}

export type ScriptLanguage = "js" | "ts";

export type ScriptScan =
	| { ok: true; language: ScriptLanguage; exports: string[]; imports: string[] }
	| { ok: false; error: ScriptDiagnostic };

function scanAs(source: string, language: ScriptLanguage): ScriptScan {
	const { exports, imports } = new Bun.Transpiler({ loader: language }).scan(
		source,
	);
	return {
		ok: true,
		language,
		exports,
		imports: imports
			.filter((item) => item.kind === "import-statement")
			.map((item) => item.path),
	};
}

/**
 * Parses a script without running it. TypeScript goes first in source that
 * imports `@devicesdk/*`: `kv.get<number>("x")` is also valid JavaScript, but
 * there it compares. A bundle of the CLI has no such imports and is JavaScript.
 */
export function scanScript(source: string): ScriptScan {
	let js: ScriptScan | undefined;
	try {
		js = scanAs(source, "js");
		if (!js.ok || !js.imports.some((n) => SCRIPT_MODULE_NAMES.includes(n))) {
			return js;
		}
	} catch {
		// Not JavaScript
	}
	try {
		return scanAs(source, "ts");
	} catch (error) {
		return js ?? { ok: false, error: parseError(error) };
	}
}

/** The first syntax error; the ones after it are usually its consequence. */
function parseError(error: unknown): ScriptDiagnostic {
	const { message, position } = (
		error instanceof AggregateError ? error.errors[0] : error
	) as {
		message?: string;
		position?: { line: number; column: number } | null;
	};
	return {
		message: `Script failed to parse: ${message ?? String(error)}`,
		...(position ? { line: position.line, column: position.column } : {}),
	};
}

/** The class to run when the caller does not name one. */
export function pickEntrypoint(
	exports: string[],
	preferred?: string | null,
): string | null {
	if (preferred && exports.includes(preferred)) return preferred;
	if (exports.includes("default")) return "default";
	return exports.length === 1 ? (exports[0] ?? null) : null;
}

function invalid(diagnostics: ScriptDiagnostic[]): ValidationResult {
	return {
		valid: false,
		errors: diagnostics.map(({ message, line }) =>
			line === undefined ? message : `line ${line}: ${message}`,
		),
		warnings: [],
		diagnostics,
	};
}

/** Position of the import of `name`, so an editor can point at it. */
function importPosition(
	source: string,
	name: string,
): Partial<ScriptDiagnostic> {
	for (const [index, text] of source.split("\n").entries()) {
		for (const quoted of [`"${name}"`, `'${name}'`]) {
			const column = text.indexOf(quoted);
			if (column >= 0) return { line: index + 1, column: column + 1 };
		}
	}
	return {};
}

/**
 * Statically validates an uploaded device script without executing it: syntax,
 * imports that will not resolve on the server, and the exported class. Actual
 * execution is deferred to first device connect (shared device engine).
 */
export async function validateUserScript(
	script: string,
	entrypointName: string,
): Promise<ValidationResult> {
	if (!JS_IDENTIFIER_REGEX.test(entrypointName)) {
		return invalid([
			{ message: "Entrypoint name is not a valid JavaScript identifier" },
		]);
	}
	const scan = scanScript(script);
	if (!scan.ok) return invalid([scan.error]);
	const unresolved = scan.imports.filter(
		(name) =>
			!SCRIPT_MODULE_NAMES.includes(name) &&
			!isBuiltin(name) &&
			!name.startsWith("bun:"),
	);
	if (unresolved.length > 0) {
		return invalid(
			unresolved.map((name) => ({
				message: `Cannot import "${name}": the server only has @devicesdk/core and Node.js modules. Use the CLI to bundle other packages.`,
				...importPosition(script, name),
			})),
		);
	}
	if (
		!scan.exports.includes(entrypointName) &&
		!scan.exports.includes("default")
	) {
		return invalid([
			{
				message: `Script does not export "${entrypointName}" (exports found: ${scan.exports.join(", ") || "none"})`,
			},
		]);
	}
	return { valid: true, errors: [], warnings: [], diagnostics: [] };
}
