import { describe, expect, test } from "vitest";
import {
	type CaptureContext,
	getActiveCaptureContext,
	runWithLogCapture,
} from "../../src/engine/console.js";
import { CRON_STORAGE_KEY } from "../../src/engine/cron.js";
import { BASE, scriptClass, setup } from "./helpers.js";

describe("engine dispose write guard", () => {
	test("drops late console, sink, state and KV writes from an in-flight cron", async () => {
		let release!: () => void;
		const unblock = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let captured: CaptureContext | undefined;

		const { engine, sink, storage } = setup(
			scriptClass({
				crons: { tick: "* * * * *" },
				async onCron(this: {
					env: {
						DEVICE: {
							persistLog(level: string, message: string): Promise<void>;
							emitState(entityId: string, value: unknown): Promise<void>;
							kv: { put(key: string, value: unknown): Promise<void> };
						};
					};
				}) {
					console.log("cron-start");
					captured = getActiveCaptureContext();
					entered();
					await unblock;
					console.log("cron-end");
					await this.env.DEVICE.persistLog("warn", "late-persist-log");
					await this.env.DEVICE.emitState("late-state", 1);
					await this.env.DEVICE.kv.put("late-kv", 1);
					throw new Error("late error");
				},
			}),
			{ now: BASE },
		);
		await engine.connect();
		const scheduleBefore = await storage.getInternal(CRON_STORAGE_KEY);

		const tick = engine.tick(BASE + 60_000);
		await started;
		engine.dispose("deleted");
		release();
		await tick;

		// The pre-dispose log is still captured; everything after dispose is
		// dropped even though it ran inside the old console capture context.
		expect(sink.logs.map((entry) => entry.message)).toEqual([
			JSON.stringify(["cron-start"]),
		]);
		expect(sink.states).toEqual([]);
		expect(sink.errors).toEqual([]);
		expect(storage.snapshot()).toEqual({});
		expect(await storage.getInternal(CRON_STORAGE_KEY)).toBe(scheduleBefore);

		// Direct writes and replayed capture contexts are also no-ops now.
		engine.persistLog("error", "direct-log");
		engine.emitState("direct-state", 2);
		await engine.device.kv.put("direct-kv", 2);
		runWithLogCapture(captured as CaptureContext, () =>
			console.log("replayed-after-dispose"),
		);
		expect(sink.logs).toHaveLength(1);
		expect(sink.states).toEqual([]);
		expect(storage.snapshot()).toEqual({});
	});
});
