import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { SimulateConfig, SimulateSandboxMode } from "../config";
import { logger } from "../foundation/logger";

/**
 * Execution policy for `devicesdk_simulate` (security review follow-up).
 *
 * `SIMULATE_SANDBOX` selects the mode:
 *
 * - `auto` (default): inline scripts are allowed only when bubblewrap exists
 *   AND a startup self-test passes. Otherwise inline is disabled and simulate
 *   can run only the device's own deployed script (which already runs
 *   in-process in production).
 * - `off`: the tool is disabled.
 * - `unsafe`: explicit operator opt-in: inline scripts run in the hardened
 *   child process WITHOUT an OS sandbox. Logged loudly and documented.
 *
 * `SIMULATE_INLINE=false` disables inline scripts in every mode (deployed-only
 * is still allowed).
 *
 * The sandbox is bubblewrap with every namespace unshared, a minimal read-only
 * mount set, a size-capped tmpfs for /tmp, no DATA_DIR/home/srv mounts and a
 * cleared environment. It is not a capability sandbox beyond what bwrap gives;
 * see docs/mcp.md.
 */

export type { SimulateSandboxMode };

/** 768 MiB, matching the RLIMIT_AS fallback. */
export const SIMULATION_MEMORY_BYTES = 805_306_368;
export const SIMULATION_TMPFS_BYTES = 67_108_864;

export interface SimulationPolicy {
	mode: SimulateSandboxMode;
	enabled: boolean;
	/** True when the child runs inside real bubblewrap namespaces. */
	sandbox: boolean;
	/** True when a caller-supplied `script` is accepted. */
	inlineAllowed: boolean;
	/** Absolute path of the bun binary used for the child. */
	bunPath: string;
	/** bubblewrap path when `sandbox` is true. */
	bwrapPath?: string;
	/** Memory limit mechanism actually in use. */
	memory: "cgroup" | "rlimit";
	/** Human-readable explanation (logs/docs/error details). */
	reason: string;
}

interface ProbeResult {
	bwrapPath?: string;
	memory: "cgroup" | "rlimit";
}

const cache = new Map<string, Promise<SimulationPolicy>>();

function killHard(pid: number): void {
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		// no process group; fall through
	}
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// already gone
	}
}

async function runProbe(
	cmd: string[],
	timeoutMs: number,
): Promise<{ ok: boolean; stdout: string }> {
	let proc: ReturnType<typeof Bun.spawn>;
	try {
		proc = Bun.spawn({
			cmd,
			stdout: "pipe",
			stderr: "pipe",
			env: process.env,
		});
	} catch {
		return { ok: false, stdout: "" };
	}
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		killHard(proc.pid);
	}, timeoutMs);
	(timer as { unref?: () => void }).unref?.();
	try {
		const [stdout, code] = await Promise.all([
			new Response(proc.stdout as ReadableStream).text(),
			proc.exited,
		]);
		return { ok: !timedOut && code === 0, stdout };
	} catch {
		return { ok: false, stdout: "" };
	} finally {
		clearTimeout(timer);
		killHard(proc.pid);
	}
}

/** systemd user manager available for a MemoryMax scope? (best effort) */
async function probeCgroup(): Promise<boolean> {
	if (process.platform !== "linux") return false;
	if (!process.env.XDG_RUNTIME_DIR) return false;
	const result = await runProbe(
		[
			"systemd-run",
			"--user",
			"--scope",
			"-q",
			"--collect",
			"-p",
			`MemoryMax=${SIMULATION_MEMORY_BYTES}`,
			"-p",
			"MemorySwapMax=0",
			"--",
			"/bin/true",
		],
		2000,
	);
	return result.ok;
}

/** Read-only mounts the bun child needs; nothing from DATA_DIR/home/srv. */
export function bwrapBaseArgs(bunPath: string): string[] {
	const args = [
		"--unshare-all",
		"--die-with-parent",
		"--new-session",
		// Bun becomes PID 1 so /proc/1/environ is its cleared environment, not
		// bwrap's reaper (which retains a few host variables).
		"--as-pid-1",
		"--cap-drop",
		"ALL",
		"--clearenv",
	];
	for (const lib of ["/lib", "/lib64", "/usr/lib", "/usr/lib64"]) {
		if (existsSync(lib)) args.push("--ro-bind", lib, lib);
	}
	args.push(
		"--ro-bind",
		bunPath,
		"/bun",
		"--dev",
		"/dev",
		"--proc",
		"/proc",
		"--size",
		String(SIMULATION_TMPFS_BYTES),
		"--tmpfs",
		"/tmp",
		"--chdir",
		"/tmp",
		"--setenv",
		"PATH",
		"/",
		"--setenv",
		"HOME",
		"/tmp",
		"--setenv",
		"TMPDIR",
		"/tmp",
	);
	return args;
}

/** Full bwrap argv for a bound child bundle (or `-e` for the self-test). */
export function bwrapCommandArgs(options: {
	bunPath: string;
	childPath?: string;
	evalCode?: string;
}): string[] {
	const args = bwrapBaseArgs(options.bunPath);
	if (options.childPath) {
		args.push("--ro-bind", options.childPath, "/sim/child.js");
	}
	args.push("--", "/bun");
	if (options.evalCode !== undefined) {
		args.push("-e", options.evalCode);
	} else {
		args.push("/sim/child.js");
	}
	return args;
}

/**
 * systemd-run prefix for the memory/task cgroup. Shared by the startup
 * self-test and the runtime launch command so both run under identical limits.
 */
export function simulationSystemdPrefix(memory: "cgroup" | "rlimit"): string[] {
	if (memory !== "cgroup") return [];
	return [
		"systemd-run",
		"--user",
		"--scope",
		"-q",
		"--collect",
		"-p",
		`MemoryMax=${SIMULATION_MEMORY_BYTES}`,
		"-p",
		"MemorySwapMax=0",
		// Cgroup task cap (bwrap child + its threads); ulimit -u is per-uid and
		// includes the server, so this is the scope-local fork-bomb bound.
		"-p",
		"TasksMax=64",
		"--",
	];
}

/**
 * Self-test run inside the real namespace/mount set. It only prints
 * `bwrap-ok` when isolation is demonstrably in effect - not merely when bun
 * starts: few pids, no /etc/passwd, /srv or /home, a cleared environment, no
 * network interfaces beyond lo, no loopback connection, and a clean PID 1
 * environ. Any failure prints the reason and exits non-zero, so `auto` falls
 * back to deployed-only.
 */
const SELF_TEST_CODE = String.raw`
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const fail = (reason) => { process.stdout.write("bwrap-fail:" + reason); process.exit(1); };
const pids = fs.readdirSync("/proc").filter((pid) => /^\d+$/.test(pid));
if (pids.length > 8) fail("pids=" + pids.length);
for (const path of ["/etc/passwd", "/srv", "/home"]) {
	if (fs.existsSync(path)) fail("visible:" + path);
}
const allowed = new Set(["PATH", "HOME", "TMPDIR", "PWD", "SHLVL", "_"]);
for (const key of Object.keys(process.env)) {
	if (!allowed.has(key)) fail("env:" + key);
}
const ifaces = Object.keys(os.networkInterfaces());
if (ifaces.length > 1 || (ifaces[0] && ifaces[0] !== "lo")) fail("ifaces:" + ifaces.join(","));
try {
	const entries = fs.readFileSync("/proc/1/environ", "utf8").split(String.fromCharCode(0)).filter(Boolean);
	for (const entry of entries) {
		const key = entry.split("=")[0];
		if (!allowed.has(key)) fail("proc1:" + key);
	}
} catch {}
const connected = await new Promise((resolve) => {
	const socket = net.connect(1, "127.0.0.1");
	socket.on("connect", () => { socket.destroy(); resolve(true); });
	socket.on("error", () => resolve(false));
	setTimeout(() => { socket.destroy(); resolve(false); }, 500);
});
if (connected) fail("loopback");
process.stdout.write("bwrap-ok");
`;

async function probeSandbox(
	bunPath: string,
	memory: "cgroup" | "rlimit",
): Promise<{ ok: boolean; bwrapPath?: string }> {
	const bwrapPath = Bun.which("bwrap");
	if (!bwrapPath) return { ok: false };
	// Sanity: the child must start under the exact mount/namespace set and
	// produce output. Inline stays disabled if this fails for any reason.
	const cmd = [
		...simulationSystemdPrefix(memory),
		bwrapPath,
		...bwrapCommandArgs({ bunPath, evalCode: SELF_TEST_CODE }),
	];
	const result = await runProbe(cmd, 4000);
	return { ok: result.ok && result.stdout.includes("bwrap-ok"), bwrapPath };
}

async function computePolicy(
	config: SimulateConfig,
): Promise<SimulationPolicy> {
	const bunPath = (() => {
		try {
			return realpathSync(process.execPath);
		} catch {
			return process.execPath;
		}
	})();

	if (config.mode === "off") {
		return {
			mode: config.mode,
			enabled: false,
			sandbox: false,
			inlineAllowed: false,
			bunPath,
			memory: "rlimit",
			reason: "SIMULATE_SANDBOX=off disables devicesdk_simulate.",
		};
	}

	const memory: "cgroup" | "rlimit" = (await probeCgroup())
		? "cgroup"
		: "rlimit";
	if (memory === "rlimit" && process.platform === "linux") {
		logger.warn(
			"devicesdk_simulate using RLIMIT_AS for memory limits (no systemd user cgroup available); if the child aborts at startup, raise SIMULATION_MEMORY or run under a user systemd session.",
		);
	}

	if (config.mode === "unsafe") {
		logger.warn(
			"devicesdk_simulate is running in UNSAFE mode: inline scripts execute in a hardened child process WITHOUT an OS sandbox (bubblewrap). Only use this on a trusted single-tenant server.",
		);
		return {
			mode: config.mode,
			enabled: true,
			sandbox: false,
			inlineAllowed: config.inlineEnabled,
			bunPath,
			memory,
			reason:
				"SIMULATE_SANDBOX=unsafe: inline scripts run without an OS sandbox.",
		};
	}

	const sandbox = await probeSandbox(bunPath, memory);
	if (sandbox.ok) {
		return {
			mode: config.mode,
			enabled: true,
			sandbox: true,
			inlineAllowed: config.inlineEnabled,
			bunPath,
			bwrapPath: sandbox.bwrapPath,
			memory,
			reason: "bubblewrap self-test passed; inline scripts are sandboxed.",
		};
	}
	logger.warn(
		"devicesdk_simulate: bubblewrap missing or self-test failed; inline scripts are DISABLED (simulate accepts only the deployed script). Install bubblewrap with user namespaces enabled, or set SIMULATE_SANDBOX=unsafe explicitly.",
	);
	return {
		mode: config.mode,
		enabled: true,
		sandbox: false,
		inlineAllowed: false,
		bunPath,
		memory,
		reason:
			"bubblewrap unavailable or self-test failed; inline scripts disabled (deployed-only).",
	};
}

/** Resolves (and caches) the policy for one server config. */
export function resolveSimulationPolicy(
	config: SimulateConfig,
): Promise<SimulationPolicy> {
	const key = `${config.mode}:${config.inlineEnabled}`;
	const hit = cache.get(key);
	if (hit) return hit;
	const promise = computePolicy(config);
	cache.set(key, promise);
	return promise;
}

/** Test-only: forget the cached self-test/policy. */
export function resetSimulationPolicyCache(): void {
	cache.clear();
}

/** Test-only: the tmpdir of the machine (documented in errors). */
export function simulationTempBase(): string {
	return tmpdir();
}
