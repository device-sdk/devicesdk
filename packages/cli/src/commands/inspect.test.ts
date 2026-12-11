import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({
	DeviceSDKApiError: class DeviceSDKApiError extends Error {},
	sendDeviceCommand: vi.fn(),
}));

vi.mock("../credentials.js", () => ({
	requireAuth: vi.fn().mockResolvedValue("token"),
}));

vi.mock("../utils.js", () => ({
	loadConfig: vi.fn(),
}));

const { default: inspect } = await import("./inspect.js");
const { sendDeviceCommand } = await import("../api.js");

describe("inspect REPL", () => {
	const originalStdin = process.stdin;
	const originalStdout = process.stdout;
	let exitSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		exitSpy = vi.spyOn(process, "exit").mockImplementation(((
			code?: number | string | null,
		) => {
			// Record and return: the close handler is async, so throwing here
			// would surface as an unhandled rejection instead of a clean exit.
			(exitSpy as unknown as { lastCode?: unknown }).lastCode = code;
		}) as never);
	});

	afterEach(() => {
		exitSpy.mockRestore();
		Object.defineProperty(process, "stdin", {
			value: originalStdin,
			configurable: true,
		});
		Object.defineProperty(process, "stdout", {
			value: originalStdout,
			configurable: true,
		});
		vi.restoreAllMocks();
	});

	function pipeInput(input: string) {
		const stdin = new PassThrough();
		stdin.end(input);
		Object.defineProperty(process, "stdin", {
			value: stdin,
			configurable: true,
		});
		Object.defineProperty(process, "stdout", {
			value: new PassThrough(),
			configurable: true,
		});
	}

	it("aborts a piped reboot on EOF without prompting a closed readline", async () => {
		pipeInput("reboot\n");
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		await inspect("device-1", { project: "proj-1" });

		// The close handler exits 0 (no ERR_USE_AFTER_CLOSE from rl.prompt()).
		await vi.waitFor(() => {
			expect(exitSpy).toHaveBeenCalledWith(0);
		});
		const printed = [
			...logSpy.mock.calls.flat(),
			...errorSpy.mock.calls.flat(),
		].join("\n");
		expect(printed).toContain("Aborted.");
		expect(printed).not.toContain("ERR_USE_AFTER_CLOSE");
	});

	it("ignores lines buffered after an exit command", async () => {
		pipeInput("exit\ngpio read 1\n");
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});

		await inspect("device-1", { project: "proj-1" });

		await vi.waitFor(() => {
			expect(exitSpy).toHaveBeenCalledWith(0);
		});
		expect(sendDeviceCommand).not.toHaveBeenCalled();
	});

	it("exits cleanly on piped EOF after a non-reboot command", async () => {
		pipeInput("gpio read abc\n");
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});

		await inspect("device-1", { project: "proj-1" });

		await vi.waitFor(() => {
			expect(exitSpy).toHaveBeenCalledWith(0);
		});
	});
});
