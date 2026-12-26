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

const { default: inspect, parseCommand } = await import("./inspect.js");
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

	it("json mode runs --command values without a readline prompt", async () => {
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		vi.mocked(sendDeviceCommand).mockResolvedValue({
			id: "resp-1",
			type: "pin_state_update",
			payload: { pin: 15, mode: "digital", value: 1 },
		});

		await inspect("device-1", {
			project: "proj-1",
			json: true,
			command: ["gpio read 15"],
		});

		const docs = stdoutSpy.mock.calls
			.map((c) => String(c[0]))
			.join("")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));

		expect(sendDeviceCommand).toHaveBeenCalledOnce();
		expect(docs[0]).toMatchObject({
			event: "result",
			commandType: "get_pin_state",
		});
		expect(docs.at(-1)).toMatchObject({
			ok: true,
			command: "devicesdk",
			data: { deviceId: "device-1", failed: 0 },
		});
		expect(logSpy).not.toHaveBeenCalled();
		// JSON mode returns, it does not call process.exit(0) like the REPL.
		expect(exitSpy).not.toHaveBeenCalled();
		stdoutSpy.mockRestore();
	});

	it("json mode reports per-command failures with an actionable code", async () => {
		const stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		const { DeviceSDKApiError } = await import("../api.js");
		vi.mocked(sendDeviceCommand).mockRejectedValue(
			Object.assign(new DeviceSDKApiError("offline", 503), { statusCode: 503 }),
		);

		await inspect("device-1", {
			project: "proj-1",
			json: true,
			command: ["temperature"],
		});
		expect(exitSpy).toHaveBeenCalledWith(1);

		const docs = stdoutSpy.mock.calls
			.map((c) => String(c[0]))
			.join("")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		expect(docs[0]).toMatchObject({
			event: "error",
			error: { code: "device_offline" },
		});
		expect(docs.at(-1)).toMatchObject({
			ok: false,
			error: { code: "inspect_command_failed" },
			data: { failed: 1 },
		});
		stdoutSpy.mockRestore();
	});
});

describe("failsafe command", () => {
	it("sends the outputs, or none for off", () => {
		expect(parseCommand("failsafe 30 4=low 5=high")).toEqual({
			command: {
				type: "configure_failsafe",
				payload: {
					timeout_ms: 30_000,
					outputs: [
						{ pin: 4, state: "low" },
						{ pin: 5, state: "high" },
					],
				},
			},
		});
		expect(parseCommand("failsafe off")).toMatchObject({
			command: { payload: { outputs: [] } },
		});
	});

	it("refuses a missing time, a missing output and a wrong state", () => {
		for (const line of ["failsafe", "failsafe 30", "failsafe 30 4=on"]) {
			expect(parseCommand(line)).toHaveProperty("error");
		}
	});
});

describe("button command", () => {
	it("builds the payload", () => {
		expect(parseCommand("button 9 down")).toEqual({
			command: { type: "configure_button", payload: { pin: 9, pull: "down" } },
		});
	});
});

describe("counter and servo commands", () => {
	it("builds the payloads", () => {
		expect(parseCommand("counter start 4 rising 5000")).toEqual({
			command: {
				type: "counter_configure",
				payload: { pin: 4, edge: "rising", pull: "up", debounce_us: 5000 },
			},
		});
		expect(parseCommand("counter encoder 4 5")).toMatchObject({
			command: { payload: { pin: 4, pin_b: 5 } },
		});
		expect(parseCommand("counter read 4 reset")).toMatchObject({
			command: { type: "counter_read", payload: { pin: 4, reset: true } },
		});
		expect(parseCommand("sleep 60")).toEqual({
			command: { type: "deep_sleep", payload: { seconds: 60 } },
		});
		expect(parseCommand("servo 5 0")).toMatchObject({
			command: { payload: { pin: 5, frequency: 50, duty_cycle: 0.0272 } },
		});
	});

	it("refuses bad arguments", () => {
		for (const line of [
			"counter",
			"counter read",
			"counter start 4 up",
			"counter encoder 4",
			"counter stop 4",
			"servo 5",
			"servo 5 200",
			"sleep",
			"sleep 0",
		]) {
			expect(parseCommand(line), line).toHaveProperty("error");
		}
	});
});
