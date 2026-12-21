import { asRecord, tailText } from "./util.ts";

export interface CliResult {
	exitCode: number;
	ok: boolean;
	envelope: Record<string, unknown> | null;
	events: Record<string, unknown>[];
	stdout: string;
	stderr: string;
	timedOut: boolean;
	parseErrors: number;
}

export interface RunCliOptions {
	cliEntry: string;
	nodeBinary: string;
	args: string[];
	cwd: string;
	env: Record<string, string>;
	timeoutMs?: number;
	expectJson?: boolean;
}

export async function runCli(options: RunCliOptions): Promise<CliResult> {
	const timeoutMs = options.timeoutMs ?? 30_000;
	const expectJson = options.expectJson ?? options.args.includes("--json");
	const proc = Bun.spawn({
		cmd: [options.nodeBinary, options.cliEntry, ...options.args],
		cwd: options.cwd,
		env: options.env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		try {
			proc.kill("SIGKILL");
		} catch {
			// Already exited.
		}
	}, timeoutMs);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	clearTimeout(timer);

	const events: Record<string, unknown>[] = [];
	let envelope: Record<string, unknown> | null = null;
	let parseErrors = 0;
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			parseErrors += 1;
			continue;
		}
		const rec = asRecord(parsed);
		if (!rec) {
			parseErrors += 1;
			continue;
		}
		if (typeof rec.event === "string") {
			events.push(rec);
		} else if (typeof rec.ok === "boolean") {
			envelope = rec;
		} else {
			parseErrors += 1;
		}
	}
	const ok =
		exitCode === 0 &&
		!timedOut &&
		(!expectJson ||
			(envelope !== null && envelope.ok === true && parseErrors === 0));
	return {
		exitCode,
		ok,
		envelope,
		events,
		stdout,
		stderr: tailText(stderr, 4_000),
		timedOut,
		parseErrors,
	};
}

export function cliCallName(args: string[]): string {
	const help = args.includes("--help") || args.includes("-h");
	const positionals = args.filter((arg) => !arg.startsWith("-"));
	const groups = new Set(["env", "backup", "ota", "tls"]);
	if (help && positionals.length === 0) return "--help";
	let label: string;
	if (positionals.length === 0) {
		label = args[0] ?? "cli";
	} else if (groups.has(positionals[0]) && positionals[1]) {
		label = `${positionals[0]} ${positionals[1]}`;
	} else {
		label = positionals[0];
	}
	return help ? `${label} --help` : label;
}
