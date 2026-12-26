/**
 * Machine-readable output for the CLI.
 *
 * Every command supports `--json` (or the global `DEVICESDK_OUTPUT=json`).
 * The contract is documented in apps/docs/src/content/docs/cli/index.md:
 *
 *   success  {"ok":true,"command":"deploy","data":{...}}
 *   failure  {"ok":false,"command":"deploy","error":{"code","message","hint?","docs?"}}
 *
 * Both documents are written to stdout (never stderr) so a caller can parse
 * stdout line by line. Errors keep the same process exit code the human mode
 * uses - the envelope does not renumber the public exit-code contract.
 *
 * Long-running commands (`logs --tail`, `dev`, `flash`, `login`, and
 * non-interactive `inspect`) stream newline-delimited JSON events instead,
 * one `{"event":"...", ...}` object per line. A terminating command ends the
 * stream with the standard envelope; `dev` and `logs --tail` only end when the
 * session ends and emit an `event` for that instead.
 */

import { EXIT } from "./exitCodes.js";

export interface JsonOptions {
	json?: boolean;
}

export interface JsonErrorBody {
	/** Stable identifier; safe to compare with `===`. */
	code: string;
	message: string;
	/** One actionable sentence telling the caller how to unblock. */
	hint?: string;
	/** Absolute URL to the docs page for this error. */
	docs?: string;
	/**
	 * Structured, machine-readable detail (for example the TypeScript
	 * diagnostics array from `build`/`deploy`/`test`). Optional and
	 * error-specific - do not parse it generically.
	 */
	details?: unknown;
}

export interface JsonSuccessEnvelope<T = unknown> {
	ok: true;
	command: string;
	data: T;
}

export interface JsonErrorEnvelope {
	ok: false;
	command: string;
	error: JsonErrorBody;
	/**
	 * Partial results for commands that failed after doing real work (e.g. a
	 * batch deploy where some devices were published). Omitted otherwise.
	 */
	data?: unknown;
}

export type JsonEnvelope<T = unknown> =
	| JsonSuccessEnvelope<T>
	| JsonErrorEnvelope;

let currentCommand = "devicesdk";
let cliJsonFlag = false;

/** Set by the CLI router before each command action runs. */
export function setCurrentCommand(command: string): void {
	currentCommand = command;
}

export function getCurrentCommand(): string {
	return currentCommand;
}

/**
 * Records the action command's `--json` flag so the process-level error
 * boundary (unhandled rejections / uncaught exceptions) still emits the JSON
 * envelope when only the flag, not DEVICESDK_OUTPUT, selected JSON mode.
 */
export function setJsonOutput(enabled: boolean): void {
	cliJsonFlag = enabled;
}

export function isJsonMode(opts?: { json?: boolean }): boolean {
	if (opts?.json) return true;
	if (cliJsonFlag) return true;
	return process.env.DEVICESDK_OUTPUT === "json";
}

function writeLine(payload: unknown): void {
	process.stdout.write(`${JSON.stringify(payload)}\n`);
}

export function emitJsonSuccess<T>(data: T): void {
	writeLine({ ok: true, command: currentCommand, data });
}

export function emitJsonError(
	message: string,
	extra: {
		code?: string;
		hint?: string;
		docs?: string;
		data?: unknown;
		details?: unknown;
	} = {},
): void {
	const error: JsonErrorBody = {
		code: extra.code ?? "command_failed",
		message,
	};
	if (extra.hint) error.hint = extra.hint;
	if (extra.docs) error.docs = extra.docs;
	if (extra.details !== undefined) error.details = extra.details;

	const envelope: JsonErrorEnvelope = {
		ok: false,
		command: currentCommand,
		error,
	};
	if (extra.data !== undefined) envelope.data = extra.data;
	writeLine(envelope);
}

/** Stream one NDJSON event. `event` plus the given fields, one line each. */
export function emitEvent(
	event: string,
	payload: Record<string, unknown> = {},
): void {
	writeLine({ event, ...payload });
}

/**
 * Low-level NDJSON writer. Prefer {@link emitEvent}; this exists for callers
 * that already build an object containing `event`.
 */
export function emitNdjson(record: unknown): void {
	writeLine(record);
}

/** Prints a line of progress, and nothing in JSON mode: stdout is for JSON there. */
export function printHuman(message: string): void {
	if (!isJsonMode()) console.log(message);
}

/** Reports wrong options of a command and ends the CLI. */
export function failOptions(message: string): never {
	if (isJsonMode()) emitJsonError(message, { code: "invalid_options" });
	else console.error(`✗ ${message}`);
	process.exit(EXIT.CONFIG_INVALID);
}

/**
 * Human-mode error line. The hint (when present) is the last line, so the
 * actionable part is what a user reads last before fixing the problem.
 */
export function printHumanError(
	message: string,
	opts: { hint?: string; docs?: string; prefix?: string } = {},
): void {
	console.error(`${opts.prefix ?? "✗"} ${message}`);
	if (opts.hint) console.error(`  ${opts.hint}`);
	if (opts.docs) console.error(`  Docs: ${opts.docs}`);
}
