import { afterEach, describe, expect, test, vi } from "vitest";
import {
	asLogSink,
	type CaptureContext,
	getActiveCaptureContext,
	runWithLogCapture,
} from "../../src/engine/console.js";
import { scriptClass, setup } from "./helpers.js";

describe("engine console capture", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("captures console.* per engine and echoes only when enabled", async () => {
		const hostCalls: unknown[][] = [];
		vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
			hostCalls.push(args);
		});

		let captured: CaptureContext | undefined;
		const loud = setup(
			scriptClass({
				async onDeviceConnect() {
					captured = getActiveCaptureContext();
					console.log("loud", 1);
				},
			}),
			{ echoConsole: true },
		);
		await loud.engine.connect();
		expect(hostCalls).toEqual([["loud", 1]]);
		expect(loud.sink.logs.map((l) => l.message)).toEqual([
			JSON.stringify(["loud", 1]),
		]);
		expect(captured?.echo).toBe(true);
		runWithLogCapture(captured as CaptureContext, () =>
			console.log("replayed"),
		);
		expect(hostCalls).toEqual([["loud", 1], ["replayed"]]);

		const quiet = setup(
			scriptClass({
				async onDeviceConnect() {
					console.log("quiet", 2);
				},
			}),
			{ echoConsole: false },
		);
		await quiet.engine.connect();
		// The second engine must not inherit the first engine's echo flag.
		expect(hostCalls).toEqual([["loud", 1], ["replayed"]]);
		expect(quiet.sink.logs.map((l) => l.message)).toEqual([
			JSON.stringify(["quiet", 2]),
		]);

		// Host logs outside a dispatch context are never captured.
		console.log("host-only");
		expect(hostCalls).toEqual([["loud", 1], ["replayed"], ["host-only"]]);
		expect(quiet.sink.logs).toHaveLength(1);
	});

	test("the capture context keeps sink and echo for crash-isolation wrappers", () => {
		const context: CaptureContext = {
			sink: { log: () => undefined },
			echo: true,
		};
		let seen: CaptureContext | undefined;
		runWithLogCapture(context, () => {
			seen = getActiveCaptureContext();
		});
		expect(seen).toBe(context);
		expect(getActiveCaptureContext()).toBeUndefined();
	});

	test("asLogSink adapts the engine sink for crash isolation", () => {
		const calls: Array<[string, string]> = [];
		const sink = asLogSink({
			log: (level, message) => calls.push([level, message]),
		});
		sink.persistLog("error", "boom");
		expect(calls).toEqual([["error", "boom"]]);
	});
});
