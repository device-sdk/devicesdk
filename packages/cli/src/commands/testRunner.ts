import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * `devicesdk test` runs every device in a short-lived child process, never in
 * the CLI process. A synchronous infinite loop in the bundle (or in a
 * scenario module) therefore cannot hang the CLI/CI: the parent kills the
 * process group after a hard timeout. Output is capped and the child exits
 * explicitly after writing its report, so user timers cannot keep it alive.
 */

const RESULT_MARKER = "__DEVICESDK_TEST_RESULT__";
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

export interface IsolatedSmokeRequest {
	vars: Record<string, string>;
	harnessUrl: string;
	bundleUrl: string;
	className: string;
	scenarioUrl?: string;
	scenario?: unknown;
	timeoutMs?: number;
}

export interface ChildReport {
	connect?: { ok: boolean; error?: string };
	crons?: Array<{ name: string; ok: boolean; error?: string }>;
	logs?: { level: string; message: string; at: number }[];
	commands?: { id: string; type: string; payload: unknown; at: number }[];
	calls?: { device: string; method: string; args: unknown[]; at: number }[];
	state?: { entityId: string; value: unknown; at: number }[];
	kv?: Record<string, unknown>;
	errors?: { step: number; description?: string; message: string }[];
}

export type IsolatedOutcome =
	| { ok: true; report: ChildReport }
	| {
			ok: false;
			kind: "timeout" | "crash" | "invalid_scenario";
			message: string;
	  };

/** Resolves the built core harness module for the child to import by URL. */
export function harnessModuleUrl(): string {
	try {
		return import.meta.resolve("@devicesdk/core/harness");
	} catch {
		const require = createRequire(import.meta.url);
		const pkg = require.resolve("@devicesdk/core/package.json");
		return pathToFileURL(
			path.join(path.dirname(pkg), "dist", "harness", "index.js"),
		).href;
	}
}

const CHILD_SOURCE = String.raw`
const MARKER = ${JSON.stringify(RESULT_MARKER)};
function emit(payload) {
	process.stdout.write("\n" + MARKER + JSON.stringify(payload) + "\n");
	// Leave immediately: user setInterval/setTimeout must not keep us alive.
	process.exit(0);
}
function validateScenario(value) {
	if (!value || typeof value !== "object" || !Array.isArray(value.steps)) {
		throw new Error("scenario must be an object with a steps array");
	}
	for (const [i, step] of value.steps.entries()) {
		if (!step || typeof step !== "object") throw new Error("steps[" + i + "] must be an object");
		const actions = ["connect", "disconnect", "message", "tick", "call"].filter((k) => step[k] !== undefined);
		if (actions.length > 1) throw new Error("steps[" + i + "] has more than one action");
		if (actions.length === 0 && step.expect === undefined) throw new Error("steps[" + i + "] has no action and no expect");
	}
	return value;
}
try {
	let raw = "";
	for await (const chunk of process.stdin) raw += chunk;
	const payload = JSON.parse(raw);
	const { createHarness, runHarnessScenario } = await import(payload.harnessUrl);
	let scenario = null;
	if (payload.scenario !== undefined) {
		scenario = validateScenario(payload.scenario);
	} else if (payload.scenarioUrl) {
		const mod = await import(payload.scenarioUrl);
		scenario = validateScenario(mod.default ?? mod.scenario);
	}

	const harness = await createHarness({
		bundle: payload.bundleUrl,
		className: payload.className,
		name: "device",
		vars: { ...payload.vars, ...(scenario?.vars ?? {}) },
		capabilities: scenario?.capabilities,
		commandResponses: scenario?.commandResponses,
		devices: scenario?.devices,
		stepTimeoutMs: scenario?.stepTimeoutMs,
		commandTimeoutMs: scenario?.commandTimeoutMs,
	});

	const emitReport = (report) => emit({ report: { ...report, logs: harness.logs, commands: harness.commands, calls: harness.calls, state: harness.state, kv: harness.kv } });
	if (scenario) {
		const result = await runHarnessScenario(harness, scenario);
		if (harness.connected) {
			try { await harness.disconnect(); } catch (error) {
				result.errors.push({ step: scenario.steps.length, description: "disconnect", message: error instanceof Error ? error.message : String(error) });
			}
		}
		emitReport({ errors: result.errors });
	} else {
		const report = { connect: { ok: false }, crons: [], errors: [] };
		try {
			await harness.connect();
			report.connect = { ok: true };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			report.connect = { ok: false, error: message };
			report.errors.push({ step: 0, description: "connect", message });
		}
		for (const name of Object.keys(harness.crons)) {
			try {
				await harness.runCron(name);
				report.crons.push({ name, ok: true });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				report.crons.push({ name, ok: false, error: message });
				report.errors.push({ step: 0, description: "cron " + name, message });
			}
		}
		if (harness.connected) {
			try {
				await harness.disconnect();
			} catch (error) {
				report.errors.push({ step: 0, description: "disconnect", message: error instanceof Error ? error.message : String(error) });
			}
		}
		for (const entry of harness.errors) {
			report.errors.push({ step: 0, description: entry.hook + (entry.name ? " " + entry.name : ""), message: entry.message });
		}
		emitReport(report);
	}
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	const invalid = /scenario|steps\[/.test(message);
	emit({ fatal: message, invalidScenario: invalid });
}
`;

function killTree(child: ChildProcess): void {
	if (child.pid) {
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {
			// not a group leader / already gone
		}
	}
	try {
		child.kill("SIGKILL");
	} catch {
		// already gone
	}
}

function extractResult(stdout: string): unknown | undefined {
	const index = stdout.lastIndexOf(RESULT_MARKER);
	if (index === -1) return undefined;
	try {
		return JSON.parse(stdout.slice(index + RESULT_MARKER.length).trim());
	} catch {
		return undefined;
	}
}

/**
 * Runs one device/test in a child process with a hard timeout. The returned
 * report is whatever the child wrote; the caller adds device metadata.
 */
export async function runDeviceIsolated(
	request: IsolatedSmokeRequest,
): Promise<IsolatedOutcome> {
	const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	return new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let child: ChildProcess;
		try {
			child = spawn(
				process.execPath,
				["--input-type=module", "-e", CHILD_SOURCE],
				{
					cwd: process.cwd(),
					stdio: ["pipe", "pipe", "pipe"],
					detached: true,
				},
			);
		} catch (error) {
			resolve({
				ok: false,
				kind: "crash",
				message: `Could not start the test process: ${error instanceof Error ? error.message : String(error)}`,
			});
			return;
		}

		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, timeoutMs);
		timer.unref?.();

		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk.toString("utf-8");
			else killTree(child);
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 64 * 1024) stderr += chunk.toString("utf-8");
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ ok: false, kind: "crash", message: error.message });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			killTree(child);
			if (timedOut) {
				resolve({
					ok: false,
					kind: "timeout",
					message: `The test process did not finish within ${timeoutMs}ms and was killed.`,
				});
				return;
			}
			const parsed = extractResult(stdout) as
				| { report?: ChildReport; fatal?: string; invalidScenario?: boolean }
				| undefined;
			if (!parsed) {
				resolve({
					ok: false,
					kind: "crash",
					message: `The test process exited without a result (exit ${code}). ${stderr.slice(0, 300)}`,
				});
				return;
			}
			if (parsed.fatal) {
				resolve({
					ok: false,
					kind: parsed.invalidScenario ? "invalid_scenario" : "crash",
					message: parsed.fatal,
				});
				return;
			}
			resolve({ ok: true, report: parsed.report ?? {} });
		});

		child.stdin?.write(
			JSON.stringify({
				harnessUrl: request.harnessUrl,
				bundleUrl: request.bundleUrl,
				className: request.className,
				vars: request.vars,
				scenario: request.scenario,
				scenarioUrl: request.scenarioUrl,
			}),
		);
		child.stdin?.end();
	});
}
