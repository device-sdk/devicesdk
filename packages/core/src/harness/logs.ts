import { serializeLogArgs } from "../logFormat.js";
import type { HarnessLog } from "./types.js";

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;
type ConsoleLevel = (typeof LEVELS)[number];

type ConsoleMethod = (...args: unknown[]) => void;

function formatArg(value: unknown): string {
	if (typeof value === "string") return value;
	if (value instanceof Error)
		return value.stack ?? `${value.name}: ${value.message}`;
	try {
		return JSON.stringify(value);
	} catch {
		try {
			return String(value);
		} catch {
			return "[unserializable]";
		}
	}
}

function formatArgs(args: unknown[]): string {
	return args.map(formatArg).join(" ");
}

/**
 * Captures `console.*` calls into the harness log while a step runs.
 *
 * The harness is documented as single-threaded/non-reentrant per instance, so
 * patching the global console is safe. Nested captures (an RPC call inside a
 * step) only patch once: `enter`/`exit` are depth-counted. Calls made from
 * detached async work after the step returns are not captured (same limitation
 * as a "console prefix" approach); the CLI runner isolates each test in its own
 * child process anyway.
 */
export class ConsoleCapture {
	private depth = 0;
	private originals: Partial<Record<ConsoleLevel, ConsoleMethod>> = {};

	constructor(
		private readonly logs: HarnessLog[],
		private readonly now: () => number,
		private readonly echo: boolean,
	) {}

	enter(): void {
		this.depth += 1;
		if (this.depth > 1) return;
		for (const level of LEVELS) {
			this.originals[level] = console[level] as ConsoleMethod;
			const original = console[level].bind(console);
			console[level] = (...args: unknown[]) => {
				if (this.echo) original(...args);
				this.logs.push({
					level,
					message: serializeLogArgs(args),
					at: this.now(),
				});
			};
		}
	}

	exit(): void {
		if (this.depth === 0) return;
		this.depth -= 1;
		if (this.depth > 0) return;
		for (const level of LEVELS) {
			const original = this.originals[level];
			if (original) console[level] = original;
			delete this.originals[level];
		}
	}
}
