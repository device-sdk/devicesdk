import type { ButtonEvent } from "@devicesdk/core";

export interface ButtonConfig {
	pressed: "high" | "low";
	doubleClickMs: number;
	longPressMs: number;
}

/**
 * Tells clicks, double clicks and long presses apart like the firmware does
 * (`gpio_input.h`). Give it every change of the pin.
 */
export function createButtonDetector(
	config: ButtonConfig,
	emit: (event: ButtonEvent["payload"]["event"]) => void,
): (level: "high" | "low") => void {
	let longTimer: ReturnType<typeof setTimeout> | undefined;
	let clickTimer: ReturnType<typeof setTimeout> | undefined;
	return (level) => {
		if (level === config.pressed) {
			longTimer = setTimeout(() => {
				longTimer = undefined;
				clearTimeout(clickTimer);
				clickTimer = undefined;
				emit("long_press");
			}, config.longPressMs);
			return;
		}
		if (longTimer === undefined) return;
		clearTimeout(longTimer);
		longTimer = undefined;
		if (clickTimer !== undefined) {
			clearTimeout(clickTimer);
			clickTimer = undefined;
			emit("double_click");
		} else if (config.doubleClickMs === 0) {
			emit("click");
		} else {
			clickTimer = setTimeout(() => {
				clickTimer = undefined;
				if (longTimer === undefined) emit("click");
			}, config.doubleClickMs);
		}
	};
}
