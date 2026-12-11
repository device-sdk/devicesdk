import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

/**
 * Server-side execution of the headless harness for `devicesdk_simulate`.
 *
 * User script code NEVER runs on the server's event loop. Every simulation is
 * a separate short-lived Bun child process:
 *
 * - a synchronous infinite loop cannot block the server: the parent SIGKILLs
 *   the child after `timeoutMs` (hard wall-clock limit);
 * - a huge allocation is contained by `ulimit -v` on Linux (768 MiB) and, in
 *   any case, by process isolation: the OOM only kills the child;
 * - stdout/stderr are read with a hard byte cap, and the child truncates logs,
 *   commands, state and KV before serialising them;
 * - the child gets a minimal environment (PATH/HOME/TMPDIR) so server secrets
 *   in `process.env` are not visible to the script;
 * - common network globals (`fetch`, `WebSocket`, `XMLHttpRequest`) are
 *   replaced by throwing stubs before the script is imported. This is NOT a
 *   security sandbox - dynamic `import("node:fs")` still works inside the
 *   child, and the script is the user's own code (the same trust level it has
 *   in production). The isolation protects server availability, not secrets.
 */

/** Hard wall-clock limit for a whole simulation (including child startup). */
export const DEFAULT_SIMULATION_TIMEOUT_MS = 5000;
export const MAX_SIMULATION_TIMEOUT_MS = 15_000;
/** Concurrent simulations per server process; the rest get rate_limited. */
export const MAX_CONCURRENT_SIMULATIONS = 2;
/** Serialized child result cap; the child truncates arrays well below this. */
export const MAX_SIMULATION_OUTPUT_BYTES = 1_000_000;
/** Linux RLIMIT_AS for the child (768 MiB); Bun needs ~40 MiB to start. */
const CHILD_MEMORY_LIMIT_KB = 786_432;
/** Marker the child writes once, after any script stdout noise. */
export const SIMULATION_RESULT_MARKER = "__DEVICESDK_SIMULATION_RESULT__";

export interface SimulationCommandResponseSpec {
	response?: { type: string; payload?: unknown };
	error?: string;
	timeout?: boolean;
	delayMs?: number;
}

export interface SimulationStep {
	connect?: true;
	disconnect?: true;
	message?: { type: string; payload?: unknown; id?: string };
	tick?: string | number;
	call?: string | { method: string; args?: unknown[] };
	description?: string;
}

export interface SimulationRequest {
	script: string;
	entrypoint?: string;
	steps: SimulationStep[];
	vars: Record<string, string>;
	commandResponses?: Record<string, SimulationCommandResponseSpec>;
	capabilities?: string[];
	timeoutMs?: number;
	deviceId: string;
}

export interface SimulationError {
	step: number;
	description?: string;
	message: string;
}

export interface SimulationResult {
	ok: boolean;
	steps: number;
	errors: SimulationError[];
	logs: { level: string; message: string; at: number }[];
	commands: { id: string; type: string; payload: unknown; at: number }[];
	state: { entityId: string; value: unknown; at: number }[];
	kv: Record<string, unknown>;
	truncated: { logs: boolean; commands: boolean; state: boolean; kv: boolean };
	durationMs: number;
}

export type SimulationOutcome =
	| { ok: true; result: SimulationResult }
	| {
			ok: false;
			code: "simulation_timeout" | "simulation_failed";
			message: string;
			details?: Record<string, unknown>;
	  };

// --------------------------------------------------------------- concurrency

let active = 0;

/** Returns true and reserves a slot, or false when both slots are busy. */
export function acquireSimulationSlot(): boolean {
	if (active >= MAX_CONCURRENT_SIMULATIONS) return false;
	active += 1;
	return true;
}

export function releaseSimulationSlot(): void {
	if (active > 0) active -= 1;
}

/** Test-only: reset the in-process counter. */
export function resetSimulationSlots(): void {
	active = 0;
}

export function activeSimulations(): number {
	return active;
}

// ------------------------------------------------------------------ child IO

async function readCapped(
	stream: ReadableStream<Uint8Array> | undefined,
	maxBytes: number,
	onOverflow: () => void,
): Promise<{ text: string; truncated: boolean }> {
	if (!stream) return { text: "", truncated: false };
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (total + value.length > maxBytes) {
				chunks.push(value.slice(0, Math.max(0, maxBytes - total)));
				total = maxBytes;
				truncated = true;
				onOverflow();
				break;
			}
			chunks.push(value);
			total += value.length;
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.length;
	}
	return { text: new TextDecoder().decode(merged), truncated };
}

function extractResult(stdout: string): unknown | undefined {
	const markerIndex = stdout.lastIndexOf(SIMULATION_RESULT_MARKER);
	if (markerIndex === -1) return undefined;
	const json = stdout
		.slice(markerIndex + SIMULATION_RESULT_MARKER.length)
		.trim();
	try {
		return JSON.parse(json);
	} catch {
		return undefined;
	}
}

function childCommand(): string[] {
	const bun = process.execPath || "bun";
	const childPath = fileURLToPath(
		new URL("./simulateChild.ts", import.meta.url),
	);
	if (process.platform === "linux") {
		// `ulimit -v` is unavailable on macOS; there the parent kill timeout and
		// process isolation still contain the simulation.
		return [
			"/bin/sh",
			"-c",
			`ulimit -v ${CHILD_MEMORY_LIMIT_KB} 2>/dev/null || true; exec "$0" "$1"`,
			bun,
			childPath,
		];
	}
	return [bun, childPath];
}

/**
 * Runs one simulation in a killed-on-timeout child process. The caller must
 * hold a simulation slot (see `acquireSimulationSlot`).
 */
export async function runSimulation(
	request: SimulationRequest,
): Promise<SimulationOutcome> {
	const timeoutMs = Math.min(
		Math.max(250, request.timeoutMs ?? DEFAULT_SIMULATION_TIMEOUT_MS),
		MAX_SIMULATION_TIMEOUT_MS,
	);
	const payload = JSON.stringify({
		script: request.script,
		entrypoint: request.entrypoint,
		steps: request.steps,
		vars: request.vars,
		commandResponses: request.commandResponses ?? {},
		capabilities: request.capabilities,
		timeoutMs,
		deviceId: request.deviceId,
	});

	let timedOut = false;
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn({
			cmd: childCommand(),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
			env: {
				// Minimal environment: never leak server secrets to user code.
				PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
				HOME: tmpdir(),
				TMPDIR: tmpdir(),
			},
		});
	} catch (error) {
		return {
			ok: false,
			code: "simulation_failed",
			message: `Could not start the simulation process: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	const kill = () => {
		try {
			proc.kill("SIGKILL");
		} catch {
			// already exited
		}
	};
	const timer = setTimeout(() => {
		timedOut = true;
		kill();
	}, timeoutMs);
	(timer as { unref?: () => void }).unref?.();

	const overflow = () => kill();
	try {
		const stdin = proc.stdin as
			| { write(data: string): number; end(): Promise<void> }
			| undefined;
		if (!stdin) {
			return {
				ok: false,
				code: "simulation_failed",
				message: "Could not open the simulation process stdin.",
			};
		}
		stdin.write(payload);
		await stdin.end();
		const [stdout, stderr] = await Promise.all([
			readCapped(
				proc.stdout as ReadableStream<Uint8Array>,
				MAX_SIMULATION_OUTPUT_BYTES,
				overflow,
			),
			readCapped(
				proc.stderr as ReadableStream<Uint8Array>,
				64 * 1024,
				() => {},
			),
		]);
		const exitCode = await proc.exited;

		if (timedOut) {
			return {
				ok: false,
				code: "simulation_timeout",
				message: `The simulation did not finish within ${timeoutMs}ms and was killed.`,
			};
		}
		if (stdout.truncated) {
			return {
				ok: false,
				code: "simulation_failed",
				message: "The simulation produced too much output and was stopped.",
				details: { limit_bytes: MAX_SIMULATION_OUTPUT_BYTES },
			};
		}

		const parsed = extractResult(stdout.text);
		if (parsed === undefined) {
			return {
				ok: false,
				code: "simulation_failed",
				message: `The simulation process exited without a result (exit ${exitCode}).`,
				details: {
					exit_code: exitCode,
					stderr: stderr.text.slice(0, 500),
				},
			};
		}

		const result = parsed as SimulationResult | { fatal?: string };
		if ("fatal" in result && result.fatal) {
			return {
				ok: false,
				code: "simulation_failed",
				message: "The simulation failed to start.",
				details: { reason: result.fatal.slice(0, 500) },
			};
		}
		return { ok: true, result: result as SimulationResult };
	} catch (error) {
		return {
			ok: false,
			code: "simulation_failed",
			message: `The simulation process failed: ${error instanceof Error ? error.message : String(error)}`,
		};
	} finally {
		clearTimeout(timer);
		kill();
	}
}
