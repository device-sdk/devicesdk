import { describe, expect, test } from "vitest";
import { CRON_STORAGE_KEY } from "../../src/engine/cron.js";
import { BASE, RecordingTransport, scriptClass, setup } from "./helpers.js";

describe("engine alarm contract", () => {
	test("fireDueCrons respects an adapter connection gate", async () => {
		let alive = true;
		let fired = 0;
		const { engine } = setup(
			scriptClass({
				crons: { tick: "* * * * *" },
				async onCron() {
					fired++;
				},
			}),
			{ now: BASE, isConnectionAlive: () => alive },
		);
		await engine.connect();
		alive = false;
		expect(await engine.fireDueCrons(BASE + 60_000)).toEqual([]);
		expect(fired).toBe(0);
		alive = true;
		expect(await engine.fireDueCrons(BASE + 60_000)).toEqual(["tick"]);
		expect(fired).toBe(1);
	});
});

describe("engine pending commands", () => {
	test("rejectPendingCommands rejects a waiter with the adapter reason", async () => {
		const { engine } = setup(scriptClass({}), {
			transport: new RecordingTransport(),
		});
		await engine.connect();
		const wait = engine.device.sendCommandAndWait({
			type: "get_temperature",
			payload: {},
		});
		engine.rejectPendingCommands("Replaced by a new device connection");
		await expect(wait).rejects.toThrow(/Replaced by a new device connection/);
	});

	test("raw send bypasses payload validation for endpoint callers", async () => {
		const transport = new RecordingTransport();
		const { engine } = setup(scriptClass({}), { transport });
		await engine.connect();
		await expect(
			engine.device.sendCommand({ type: "get_pin_state", payload: { pin: 1 } }),
		).rejects.toMatchObject({ code: "invalid_argument" });
		const raw = engine.sendCommandAndWaitRaw({
			type: "get_pin_state",
			payload: { pin: 1 },
		});
		// It reached the transport (no response), then timed out/rejected.
		expect(transport.sent).toHaveLength(1);
		engine.rejectPendingCommands("done");
		await expect(raw).rejects.toThrow(/done/);
	});

	test("dispose during a due cron does not rewrite the schedule", async () => {
		let engineRef: ReturnType<typeof setup>["engine"] | undefined;
		const { engine, storage } = setup(
			scriptClass({
				crons: { tick: "* * * * *" },
				async onCron() {
					engineRef?.dispose("deleted");
				},
			}),
			{ now: BASE },
		);
		engineRef = engine;
		await engine.connect();
		const before = await storage.getInternal(CRON_STORAGE_KEY);
		await engine.tick(BASE + 60_000);
		expect(await storage.getInternal(CRON_STORAGE_KEY)).toBe(before);
	});
});
