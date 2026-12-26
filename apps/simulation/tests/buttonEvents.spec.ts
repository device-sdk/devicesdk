import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createButtonDetector } from "../src/lib/buttonEvents";

describe("createButtonDetector", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	function setup(doubleClickMs = 300) {
		const events: string[] = [];
		const change = createButtonDetector(
			{ pressed: "low", doubleClickMs, longPressMs: 600 },
			(event) => events.push(event),
		);
		const press = (ms: number) => {
			change("low");
			vi.advanceTimersByTime(ms);
			change("high");
		};
		return { events, press };
	}

	it("tells a click, a double click and a long press apart", () => {
		const { events, press } = setup();
		press(80);
		expect(events).toEqual([]);
		vi.advanceTimersByTime(400);
		press(80);
		vi.advanceTimersByTime(100);
		press(80);
		vi.advanceTimersByTime(400);
		press(1000);
		vi.advanceTimersByTime(400);
		expect(events).toEqual(["click", "double_click", "long_press"]);
	});

	it("reports a click at once without double clicks", () => {
		const { events, press } = setup(0);
		press(80);
		expect(events).toEqual(["click"]);
	});
});
