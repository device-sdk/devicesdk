import { describe, expect, test } from "bun:test";
import {
	buildSimulationCommand,
	countUidTasks,
	nprocLimit,
	redactPaths,
} from "../../src/mcp/simulation";
import {
	bwrapBaseArgs,
	bwrapCommandArgs,
	SIMULATION_TMPFS_BYTES,
	type SimulationPolicy,
	simulationSystemdPrefix,
} from "../../src/mcp/simulationPolicy";

describe("bubblewrap argument construction", () => {
	const args = bwrapBaseArgs("/usr/local/bin/bun");

	test("unshares every namespace, clears env and drops capabilities", () => {
		expect(args).toContain("--unshare-all");
		expect(args).toContain("--die-with-parent");
		expect(args).toContain("--new-session");
		// Bun is PID 1 so /proc/1/environ is the cleared env, not bwrap's.
		expect(args).toContain("--as-pid-1");
		expect(args).toContain("--clearenv");
		expect(args.slice(args.indexOf("--cap-drop"))).toContain("ALL");
	});

	test("mounts a new /proc and a size-capped tmpfs, no data/home/srv", () => {
		expect(args).toContain("--proc");
		expect(args).toContain("/proc");
		const tmpIndex = args.indexOf("--tmpfs");
		expect(args[tmpIndex + 1]).toBe("/tmp");
		expect(args[tmpIndex - 2]).toBe("--size");
		expect(args[tmpIndex - 1]).toBe(String(SIMULATION_TMPFS_BYTES));
		for (const forbidden of ["/srv", "/home", "/data", "/root"]) {
			expect(args).not.toContain(forbidden);
		}
	});

	test("child bundle is bound read-only at /sim/child.js", () => {
		const cmd = bwrapCommandArgs({
			bunPath: "/usr/local/bin/bun",
			childPath: "/tmp/run-123/child.js",
		});
		expect(cmd).toContain("--ro-bind");
		expect(cmd[cmd.indexOf("/tmp/run-123/child.js") + 1]).toBe("/sim/child.js");
		expect(cmd.slice(-3)).toEqual(["--", "/bun", "/sim/child.js"]);
	});
});

describe("stderr redaction", () => {
	test("removes absolute paths and caps length", () => {
		const text = redactPaths(
			"Error at /srv/apps/devicesdk/data/devicesdk.sqlite and /home/apps/x: boom",
		);
		expect(text).not.toContain("/srv");
		expect(text).not.toContain("/home");
		expect(text).toContain("<path>");
		expect(redactPaths("x".repeat(1000)).length).toBe(300);
	});
});

describe("systemd-run argv parity (self-test and runtime)", () => {
	const base: SimulationPolicy = {
		mode: "auto",
		enabled: true,
		sandbox: false,
		inlineAllowed: true,
		bunPath: "/usr/local/bin/bun",
		memory: "cgroup",
		reason: "test",
	};

	test("runtime uses the same prefix, including TasksMax", () => {
		const prefix = simulationSystemdPrefix("cgroup");
		expect(prefix).toContain("TasksMax=64");
		expect(prefix).toContain("MemoryMax=805306368");
		const cmd = buildSimulationCommand(base, "/run/child.js", undefined);
		const inner = cmd.slice(cmd.indexOf("systemd-run"));
		expect(inner).toEqual([...prefix, "/usr/local/bin/bun", "/run/child.js"]);
		// With a cgroup the per-uid ulimit is intentionally skipped.
		expect(cmd[3]).not.toContain("ulimit -u");
	});

	test("without a cgroup the per-uid limit is current tasks + headroom", () => {
		const policy: SimulationPolicy = { ...base, memory: "rlimit" };
		const limit = nprocLimit();
		expect(limit).toBeGreaterThanOrEqual(256);
		expect(limit).toBeGreaterThanOrEqual(countUidTasks() + 128);
		const cmd = buildSimulationCommand(policy, "/run/child.js", limit);
		expect(cmd[3]).toContain(`ulimit -u ${limit}`);
	});

	test("counts tasks for this uid on Linux", () => {
		if (process.platform !== "linux") return;
		expect(countUidTasks()).toBeGreaterThan(0);
	});
});
