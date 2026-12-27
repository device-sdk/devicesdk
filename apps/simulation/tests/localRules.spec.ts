import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalRules, type WireLocalRule } from "../src/lib/localRules";

function setup(rules: WireLocalRule[]) {
	const changes: string[] = [];
	const high = new Set<number>();
	const engine = new LocalRules(rules, {
		isHigh: (pin) => high.has(pin),
		set: (pin, state, rule) => {
			if (state === "high") high.add(pin);
			else high.delete(pin);
			changes.push(`${rule}:${pin}=${state}`);
		},
	});
	return { engine, changes };
}

describe("LocalRules", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("toggles an output with a click", () => {
		const { engine, changes } = setup([
			{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } },
		]);
		for (let i = 0; i < 2; i++) {
			engine.digitalChanged(4, "low");
			vi.advanceTimersByTime(80);
			engine.digitalChanged(4, "high");
		}
		expect(changes).toEqual(["0:5=high", "0:5=low"]);
	});

	it("ends after for_ms, counted from the last time", () => {
		const { engine, changes } = setup([
			{
				when: { pin: 4, event: "low" },
				set: { pin: 5, state: "high", for_ms: 1000 },
			},
		]);
		engine.digitalChanged(4, "low");
		vi.advanceTimersByTime(800);
		engine.digitalChanged(4, "low");
		vi.advanceTimersByTime(800);
		expect(changes).toEqual(["0:5=high", "0:5=high"]);
		vi.advanceTimersByTime(300);
		expect(changes.at(-1)).toBe("0:5=low");
	});

	it("acts once when an analog value crosses the level", () => {
		const { engine, changes } = setup([
			{ when: { pin: 3, above: 2000 }, set: { pin: 5, state: "high" } },
		]);
		for (const value of [1000, 2100, 2200, 1000, 2100]) {
			engine.analogChanged(3, value);
		}
		expect(changes).toEqual(["0:5=high", "0:5=high"]);
	});
});
