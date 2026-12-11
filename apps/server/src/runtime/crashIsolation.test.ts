import { afterEach, describe, expect, test } from "bun:test";
import { promisify } from "node:util";
import { type LogSink, runWithLogCapture } from "./consoleCapture";
import {
	type CrashIsolationDeps,
	type CrashIsolationHandle,
	handleUncaughtException,
	installCrashIsolation,
} from "./crashIsolation";

interface Recorded {
	level: string;
	message: string;
}

function makeSink(): { sink: LogSink; logs: Recorded[] } {
	const logs: Recorded[] = [];
	return {
		logs,
		sink: {
			persistLog(level, message) {
				logs.push({ level, message });
			},
		},
	};
}

function makeDeps(): { deps: CrashIsolationDeps; exits: number[] } {
	const exits: number[] = [];
	return {
		exits,
		deps: {
			logger: { error() {} },
			exit: (code) => {
				exits.push(code);
			},
		},
	};
}

async function tick(ms = 30): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

let installed: CrashIsolationHandle | undefined;
afterEach(() => {
	installed?.uninstall();
	installed = undefined;
});

describe("crash isolation", () => {
	test("attributes an uncaught exception to the active script sink", () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();

		const keptAlive = runWithLogCapture(sink, () =>
			handleUncaughtException(new Error("boom"), deps),
		);

		expect(keptAlive).toBe(true);
		expect(exits).toEqual([]);
		expect(logs).toHaveLength(1);
		expect(logs[0].level).toBe("error");
		expect(logs[0].message).toContain("boom");
	});

	test("exits when no script context is active", () => {
		const { deps, exits } = makeDeps();

		const keptAlive = handleUncaughtException(new Error("global"), deps);

		expect(keptAlive).toBe(false);
		expect(exits).toEqual([1]);
	});

	test("a synchronous throw in a script timer is persisted, not fatal", async () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();
		installed = installCrashIsolation(deps);

		runWithLogCapture(sink, () => {
			setTimeout(() => {
				throw new Error("timer-boom");
			}, 0);
		});
		await tick();

		expect(exits).toEqual([]);
		expect(logs.some((l) => l.message.includes("timer-boom"))).toBe(true);
	});

	test("a rejected async timer callback is persisted, not fatal", async () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();
		installed = installCrashIsolation(deps);

		runWithLogCapture(sink, () => {
			setTimeout(async () => {
				await Promise.resolve();
				throw new Error("async-timer-boom");
			}, 0);
		});
		await tick();

		expect(exits).toEqual([]);
		expect(logs.some((l) => l.message.includes("async-timer-boom"))).toBe(true);
	});

	test("a throw in a script microtask is persisted, not fatal", async () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();
		installed = installCrashIsolation(deps);

		runWithLogCapture(sink, () => {
			queueMicrotask(() => {
				throw new Error("microtask-boom");
			});
		});
		await tick();

		expect(exits).toEqual([]);
		expect(logs.some((l) => l.message.includes("microtask-boom"))).toBe(true);
	});

	test("preserves function properties so util.promisify(setTimeout) still works", async () => {
		installed = installCrashIsolation(makeDeps().deps);
		await promisify(setTimeout)(1);
	});

	test("a null-prototype thrown value is described safely and does not exit", () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();

		const keptAlive = runWithLogCapture(sink, () =>
			handleUncaughtException(Object.create(null), deps),
		);

		expect(keptAlive).toBe(true);
		expect(exits).toEqual([]);
		expect(logs).toHaveLength(1);
		expect(logs[0].message).toContain("Unknown error");
	});

	test("a failing log write keeps the process alive", () => {
		const { deps, exits } = makeDeps();
		const brokenSink: LogSink = {
			persistLog() {
				throw new Error("db full");
			},
		};

		const keptAlive = runWithLogCapture(brokenSink, () =>
			handleUncaughtException(new Error("boom"), deps),
		);

		expect(keptAlive).toBe(true);
		expect(exits).toEqual([]);
	});

	test("a throwing interval is rate limited per sink", async () => {
		const { sink, logs } = makeSink();
		const { deps, exits } = makeDeps();
		installed = installCrashIsolation(deps);

		const timer = runWithLogCapture(sink, () =>
			setInterval(() => {
				throw new Error("tick-boom");
			}, 1),
		);
		await tick(120);
		clearInterval(timer);

		expect(exits).toEqual([]);
		expect(logs.length).toBeGreaterThan(0);
		expect(logs.length).toBeLessThanOrEqual(10);
	});

	test("rate-limited uncaught errors do not produce server log lines", () => {
		const { sink, logs } = makeSink();
		let logged = 0;
		const deps: CrashIsolationDeps = {
			logger: {
				error() {
					logged++;
				},
			},
		};

		for (let i = 0; i < 15; i++) {
			runWithLogCapture(sink, () =>
				handleUncaughtException(new Error("flood"), deps),
			);
		}

		expect(logs).toHaveLength(10);
		expect(logged).toBe(10);
	});

	test("uninstall restores timer globals and process listeners", () => {
		const originalSetTimeout = globalThis.setTimeout;
		const listenerCount = process.listenerCount("uncaughtException");
		installed = installCrashIsolation(makeDeps().deps);

		expect(globalThis.setTimeout).not.toBe(originalSetTimeout);
		expect(process.listenerCount("uncaughtException")).toBe(listenerCount + 1);

		installed.uninstall();
		installed = undefined;

		expect(globalThis.setTimeout).toBe(originalSetTimeout);
		expect(process.listenerCount("uncaughtException")).toBe(listenerCount);
	});
});
