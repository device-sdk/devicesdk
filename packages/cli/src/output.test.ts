import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	emitEvent,
	emitJsonError,
	emitJsonSuccess,
	emitNdjson,
	getCurrentCommand,
	isJsonMode,
	printHumanError,
	setCurrentCommand,
	setJsonOutput,
} from "./output.js";

describe("JSON envelope", () => {
	let stdoutSpy: ReturnType<typeof vi.spyOn>;
	let stderrSpy: ReturnType<typeof vi.spyOn>;

	const lines = (): unknown[] =>
		stdoutSpy.mock.calls
			.map((call: unknown[]) => String(call[0]))
			.join("")
			.split("\n")
			.filter(Boolean)
			.map((line: string) => JSON.parse(line));

	beforeEach(() => {
		stdoutSpy = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		setCurrentCommand("devicesdk");
		setJsonOutput(false);
		delete process.env.DEVICESDK_OUTPUT;
	});

	afterEach(() => {
		stdoutSpy.mockRestore();
		stderrSpy.mockRestore();
		setJsonOutput(false);
		delete process.env.DEVICESDK_OUTPUT;
	});

	it("writes the success envelope with the current command", () => {
		setCurrentCommand("deploy");
		emitJsonSuccess({ projectId: "p", versions: [] });
		expect(lines()).toEqual([
			{ ok: true, command: "deploy", data: { projectId: "p", versions: [] } },
		]);
	});

	it("writes the error envelope with code, hint and docs", () => {
		setCurrentCommand("env set");
		emitJsonError("This request needs the `write` scope.", {
			code: "insufficient_scope",
			hint: "Create a token with the write scope.",
			docs: "https://docs.devicesdk.com/errors/insufficient_scope/",
		});
		expect(lines()).toEqual([
			{
				ok: false,
				command: "env set",
				error: {
					code: "insufficient_scope",
					message: "This request needs the `write` scope.",
					hint: "Create a token with the write scope.",
					docs: "https://docs.devicesdk.com/errors/insufficient_scope/",
				},
			},
		]);
	});

	it("defaults the code to command_failed and includes partial data", () => {
		emitJsonError("partial failure", { data: { published: ["a"] } });
		expect(lines()).toEqual([
			{
				ok: false,
				command: "devicesdk",
				error: { code: "command_failed", message: "partial failure" },
				data: { published: ["a"] },
			},
		]);
	});

	it("emits one parseable NDJSON object per event", () => {
		emitEvent("log", { entry: { message: "hi" } });
		emitEvent("stopped", { exitCode: 0 });
		expect(lines()).toEqual([
			{ event: "log", entry: { message: "hi" } },
			{ event: "stopped", exitCode: 0 },
		]);
	});

	it("emitNdjson keeps an explicit event field", () => {
		emitNdjson({ event: "custom", value: 1 });
		expect(lines()).toEqual([{ event: "custom", value: 1 }]);
	});

	it("honours --json and DEVICESDK_OUTPUT", () => {
		expect(isJsonMode({ json: true })).toBe(true);
		expect(isJsonMode({})).toBe(false);
		process.env.DEVICESDK_OUTPUT = "json";
		expect(isJsonMode({})).toBe(true);
	});

	it("honours the router's --json flag for global error handlers", () => {
		expect(isJsonMode()).toBe(false);
		setJsonOutput(true);
		expect(isJsonMode()).toBe(true);
		expect(isJsonMode({})).toBe(true);
		setJsonOutput(false);
		expect(isJsonMode()).toBe(false);
	});

	it("tracks the command set by the router", () => {
		setCurrentCommand("env list");
		expect(getCurrentCommand()).toBe("env list");
	});

	it("printHumanError puts the hint on the last line", () => {
		printHumanError("boom", { hint: "do this", docs: "https://x.test" });
		const calls = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0]));
		expect(calls).toEqual(["✗ boom", "  do this", "  Docs: https://x.test"]);
	});
});
