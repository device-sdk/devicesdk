import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { logger } from "../foundation/logger";
import type { SimulationPolicy } from "./simulationPolicy";
import { bwrapCommandArgs, simulationSystemdPrefix } from "./simulationPolicy";
import {
	MAX_CALLS,
	MAX_COMMANDS,
	MAX_ERROR_CHARS,
	MAX_KV_KEYS,
	MAX_LOGS,
	MAX_MESSAGE_CHARS,
	MAX_PAYLOAD_CHARS,
	MAX_STATE,
	SIMULATION_RESULT_MARKER,
	type SimulationChildRequest,
	type SimulationResult,
} from "./simulationProtocol";

export type {
	SimulationCommandResponseSpec,
	SimulationError,
	SimulationRequest,
	SimulationResult,
	SimulationStep,
} from "./simulationProtocol";

/** Hard wall-clock limit for a whole simulation (including startup). */
export const DEFAULT_SIMULATION_TIMEOUT_MS = 5000;
export const MAX_SIMULATION_TIMEOUT_MS = 15_000;
/** Global concurrent simulations per server process. */
export const MAX_CONCURRENT_SIMULATIONS = 2;
/** Concurrent simulations per token/user: one token cannot starve others. */
export const MAX_SIMULATIONS_PER_IDENTITY = 1;
/** Serialized child result cap; the child truncates arrays well below this. */
export const MAX_SIMULATION_OUTPUT_BYTES = 1_000_000;

type SimulationRequest = import("./simulationProtocol").SimulationRequest;

export type SimulationOutcome =
	| { ok: true; result: SimulationResult }
	| {
			ok: false;
			code: "simulation_timeout" | "simulation_failed";
			message: string;
			details?: Record<string, unknown>;
	  };

// --------------------------------------------------------------- concurrency

let activeGlobal = 0;
const activeByIdentity = new Map<string, number>();

export type SlotDenial =
	| { ok: true }
	| { ok: false; scope: "server" | "identity" };

/** Reserves a global + per-identity simulation slot. */
export function acquireSimulationSlot(identity: string): SlotDenial {
	if (activeGlobal >= MAX_CONCURRENT_SIMULATIONS) {
		return { ok: false, scope: "server" };
	}
	const mine = activeByIdentity.get(identity) ?? 0;
	if (mine >= MAX_SIMULATIONS_PER_IDENTITY) {
		return { ok: false, scope: "identity" };
	}
	activeGlobal += 1;
	activeByIdentity.set(identity, mine + 1);
	return { ok: true };
}

export function releaseSimulationSlot(identity: string): void {
	if (activeGlobal > 0) activeGlobal -= 1;
	const mine = activeByIdentity.get(identity) ?? 0;
	if (mine <= 1) activeByIdentity.delete(identity);
	else activeByIdentity.set(identity, mine - 1);
}

/** Test-only: reset the in-process counters. */
export function resetSimulationSlots(): void {
	activeGlobal = 0;
	activeByIdentity.clear();
}

export function activeSimulations(): number {
	return activeGlobal;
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

/** Removes absolute paths from stderr before it reaches an MCP caller. */
export function redactPaths(text: string, maxChars = 300): string {
	return text.replace(/(?:\/[A-Za-z0-9._@+-]+)+/g, "<path>").slice(0, maxChars);
}

/** SIGKILL a process group and every descendant (cross-pidns safety net). */
function killTree(pid: number): void {
	// Repeated passes until the descendant set stabilizes: a single snapshot
	// can miss children forked while we are reading /proc.
	const targets = new Set<number>([pid]);
	for (let pass = 0; pass < 5; pass++) {
		let added = false;
		let entries: string[] = [];
		try {
			entries = readdirSync("/proc");
		} catch {
			break;
		}
		for (const entry of entries) {
			if (!/^\d+$/.test(entry)) continue;
			const childPid = Number(entry);
			if (targets.has(childPid)) continue;
			try {
				const stat = readFileSync(`/proc/${entry}/stat`, "utf-8");
				// pid (comm) state ppid ... - comm may contain spaces/parens.
				const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
				const state = after[0];
				const ppid = Number(after[1]);
				if (state !== "Z" && targets.has(ppid)) {
					targets.add(childPid);
					added = true;
				}
			} catch {
				// process vanished or unreadable
			}
		}
		if (!added) break;
	}
	for (const target of targets) {
		try {
			process.kill(target, "SIGKILL");
		} catch {
			// already gone
		}
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		// no process group
	}
}

// ------------------------------------------------------------------- bundle

let childBundlePromise: Promise<string> | null = null;

/**
 * The child entry as a single self-contained ESM file. Production images ship
 * a pre-bundled file (`SIMULATE_CHILD_BUNDLE`); source checkouts bundle it once
 * on first use with Bun.build. Never contains user code.
 */
function childBundleSource(): Promise<string> {
	if (childBundlePromise) return childBundlePromise;
	childBundlePromise = (async () => {
		const shipped = process.env.SIMULATE_CHILD_BUNDLE;
		if (shipped && existsSync(shipped)) {
			return readFileSync(shipped, "utf-8");
		}
		const entry = fileURLToPath(new URL("./simulateChild.ts", import.meta.url));
		if (!existsSync(entry)) {
			throw new Error(
				`Simulation child entry not found (${entry}) and SIMULATE_CHILD_BUNDLE is unset.`,
			);
		}
		const built = await Bun.build({
			entrypoints: [entry],
			format: "esm",
			target: "bun",
			minify: false,
		});
		if (!built.success || built.outputs.length === 0) {
			throw new Error(
				`Could not bundle the simulation child: ${built.logs.map((l) => l.message).join("; ")}`,
			);
		}
		return built.outputs[0].text();
	})();
	return childBundlePromise;
}

// ---------------------------------------------------------------- validation

const childResultSchema = z
	.object({
		ok: z.boolean(),
		steps: z.number().int().min(0).max(50),
		errors: z
			.array(
				z
					.object({
						step: z.number().int().min(0).max(100),
						description: z.string().max(MAX_ERROR_CHARS).optional(),
						message: z.string().max(MAX_ERROR_CHARS),
					})
					.strict(),
			)
			.max(50),
		logs: z
			.array(
				z
					.object({
						level: z.string().max(32),
						message: z.string().max(MAX_MESSAGE_CHARS),
						at: z.number(),
					})
					.strict(),
			)
			.max(MAX_LOGS),
		commands: z
			.array(
				z
					.object({
						id: z.string().max(64),
						type: z.string().max(64),
						payload: z.unknown(),
						at: z.number(),
					})
					.strict(),
			)
			.max(MAX_COMMANDS),
		calls: z
			.array(
				z
					.object({
						device: z.string().max(128),
						method: z.string().max(128),
						args: z.unknown(),
						at: z.number(),
					})
					.strict(),
			)
			.max(MAX_CALLS),
		state: z
			.array(
				z
					.object({
						entityId: z.string().max(128),
						value: z.unknown(),
						at: z.number(),
					})
					.strict(),
			)
			.max(MAX_STATE),
		kv: z
			.record(z.string().max(128), z.unknown())
			.refine((kv) => Object.keys(kv).length <= MAX_KV_KEYS, {
				message: `more than ${MAX_KV_KEYS} keys`,
			}),
		truncated: z
			.object({
				logs: z.boolean(),
				commands: z.boolean(),
				calls: z.boolean(),
				state: z.boolean(),
				kv: z.boolean(),
			})
			.strict(),
		durationMs: z.number().min(0).max(60_000),
	})
	.strict();

type ValidatedResult = z.infer<typeof childResultSchema>;

function toResult(validated: ValidatedResult): SimulationResult {
	// Copy known fields only; ignore anything else the child might add.
	return {
		ok: validated.ok,
		steps: validated.steps,
		errors: validated.errors.map((error) => ({
			step: error.step,
			...(error.description !== undefined
				? { description: error.description }
				: {}),
			message: error.message,
		})),
		logs: validated.logs.map((log) => ({
			level: log.level,
			message: log.message,
			at: log.at,
		})),
		commands: validated.commands.map((command) => ({
			id: command.id,
			type: command.type,
			payload: command.payload,
			at: command.at,
		})),
		calls: validated.calls.map((call) => ({
			device: call.device,
			method: call.method,
			args: call.args,
			at: call.at,
		})),
		state: validated.state.map((entry) => ({
			entityId: entry.entityId,
			value: entry.value,
			at: entry.at,
		})),
		kv: validated.kv,
		truncated: validated.truncated,
		durationMs: validated.durationMs,
	};
}

// ---------------------------------------------------------------- execution

let warnedNoBash = false;

/**
 * Current tasks (threads) owned by this uid. RLIMIT_NPROC is per uid and
 * includes the server itself, so a fixed value can fail on busy machines.
 */
export function countUidTasks(): number {
	const uid = process.getuid?.();
	if (uid === undefined) return 0;
	let total = 0;
	let entries: string[] = [];
	try {
		entries = readdirSync("/proc");
	} catch {
		return 0;
	}
	for (const entry of entries) {
		if (!/^\d+$/.test(entry)) continue;
		try {
			const status = readFileSync(`/proc/${entry}/status`, "utf-8");
			const uidLine = status.match(/^Uid:\s+(\d+)/m);
			if (!uidLine || Number(uidLine[1]) !== uid) continue;
			const threads = status.match(/^Threads:\s+(\d+)/m);
			total += threads ? Number(threads[1]) : 1;
		} catch {
			// process vanished
		}
	}
	return total;
}

/** Per-uid process limit: current tasks + headroom, with a floor. */
export function nprocLimit(): number {
	return Math.max(countUidTasks() + 128, 256);
}

function limitsScript(
	policy: SimulationPolicy,
	shell: string,
	processLimit: number | undefined,
): string {
	const limits = ["ulimit -t 10", "ulimit -f 4096", "ulimit -n 64"];
	if (policy.memory === "cgroup") {
		// The scope's TasksMax=64 is the fork-bomb bound; ulimit -u would count
		// the server's own tasks too and can reject a valid child on busy hosts.
	} else if (shell.endsWith("bash") && processLimit !== undefined) {
		limits.unshift(`ulimit -u ${processLimit}`);
	} else if (!warnedNoBash) {
		warnedNoBash = true;
		logger.warn(
			"devicesdk_simulate: /bin/bash is unavailable; ulimit -u (per-uid process cap) is not applied. Relying on the cgroup TasksMax when available.",
		);
	}
	if (policy.memory === "rlimit" && process.platform === "linux") {
		// JSC may reserve more virtual memory than this; the policy logs a
		// warning and the fallback is documented. Do not hide failures.
		limits.push("ulimit -v 786432");
	}
	return limits.join("; ");
}

/** Full argv for one child. Exported for the argv parity test. */
export function buildSimulationCommand(
	policy: SimulationPolicy,
	childPath: string,
	processLimit: number | undefined,
): string[] {
	const inner = policy.sandbox
		? [
				policy.bwrapPath as string,
				...bwrapCommandArgs({ bunPath: policy.bunPath, childPath }),
			]
		: [policy.bunPath, childPath];
	const exec =
		policy.memory === "cgroup"
			? [...simulationSystemdPrefix(policy.memory), ...inner]
			: inner;
	const shell = existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
	return [
		"setsid",
		shell,
		"-c",
		`${limitsScript(policy, shell, processLimit)}; exec "$@"`,
		"devicesdk-simulate",
		...exec,
	];
}

let baseDir: string | null = null;

function simulationBaseDir(): string {
	if (!baseDir) {
		baseDir = mkdtempSync(join(tmpdir(), "devicesdk-simulate-"));
	}
	return baseDir;
}

/**
 * Runs one simulation in a killed-on-timeout child process. The caller must
 * hold a simulation slot (see `acquireSimulationSlot`).
 */
export async function runSimulation(
	request: SimulationRequest,
	policy: SimulationPolicy,
): Promise<SimulationOutcome> {
	const timeoutMs = Math.min(
		Math.max(250, request.timeoutMs ?? DEFAULT_SIMULATION_TIMEOUT_MS),
		MAX_SIMULATION_TIMEOUT_MS,
	);

	let bundle: string;
	try {
		bundle = await childBundleSource();
	} catch (error) {
		return {
			ok: false,
			code: "simulation_failed",
			message:
				"The server could not prepare the simulation runtime: " +
				(error instanceof Error ? error.message : String(error)),
		};
	}

	const runDir = mkdtempSync(join(simulationBaseDir(), "run-"));
	const childPath = join(runDir, "child.js");
	const home = join(runDir, "home");
	const tmp = join(runDir, "tmp");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	mkdirSync(tmp, { recursive: true, mode: 0o700 });
	writeFileSync(childPath, bundle, { mode: 0o600 });

	const payload: SimulationChildRequest = {
		script: request.script,
		entrypoint: request.entrypoint,
		steps: request.steps,
		vars: request.vars,
		commandResponses: request.commandResponses ?? {},
		devices: request.devices,
		capabilities: request.capabilities,
		timeoutMs,
		deviceId: request.deviceId,
	};

	let timedOut = false;
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn({
			cmd: buildSimulationCommand(
				policy,
				childPath,
				policy.memory === "cgroup" ? undefined : nprocLimit(),
			),
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
			env: {
				// Minimal environment: never leak server secrets to user code.
				// HOME/TMPDIR are per-run 0700 dirs, removed below.
				PATH: "/usr/local/bin:/usr/bin:/bin",
				HOME: home,
				TMPDIR: tmp,
				LANG: "C",
				// Only systemd-run needs these to reach the user bus for the
				// memory cgroup; bubblewrap clears the environment afterwards.
				...(policy.memory === "cgroup"
					? {
							XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
							DBUS_SESSION_BUS_ADDRESS:
								process.env.DBUS_SESSION_BUS_ADDRESS ?? "",
						}
					: {}),
			},
		});
	} catch (error) {
		rmSync(runDir, { recursive: true, force: true });
		return {
			ok: false,
			code: "simulation_failed",
			message: `Could not start the simulation process: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	const kill = () => killTree(proc.pid);
	const timer = setTimeout(() => {
		timedOut = true;
		kill();
	}, timeoutMs);
	(timer as { unref?: () => void }).unref?.();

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
		stdin.write(JSON.stringify(payload));
		await stdin.end();
		const [stdout, stderr] = await Promise.all([
			readCapped(
				proc.stdout as ReadableStream<Uint8Array>,
				MAX_SIMULATION_OUTPUT_BYTES,
				kill,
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
					stderr: redactPaths(stderr.text),
				},
			};
		}
		if (typeof parsed === "object" && parsed !== null && "fatal" in parsed) {
			const fatal = (parsed as { fatal?: unknown }).fatal;
			return {
				ok: false,
				code: "simulation_failed",
				message: "The simulation failed to start.",
				details: {
					reason: redactPaths(
						typeof fatal === "string" ? fatal : "unknown child failure",
						500,
					),
				},
			};
		}

		const validated = childResultSchema.safeParse(parsed);
		if (!validated.success) {
			return {
				ok: false,
				code: "simulation_failed",
				message: "The simulation returned a malformed report.",
				details: {
					reason: validated.error.issues
						.slice(0, 5)
						.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
						.join("; "),
				},
			};
		}

		return { ok: true, result: toResult(validated.data) };
	} catch (error) {
		logger.error(error as Error, "simulation runner failed");
		return {
			ok: false,
			code: "simulation_failed",
			message: `The simulation process failed: ${error instanceof Error ? error.message : String(error)}`,
		};
	} finally {
		clearTimeout(timer);
		kill();
		rmSync(runDir, { recursive: true, force: true });
	}
}
