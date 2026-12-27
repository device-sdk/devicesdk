import type { ConfigureLocalRulesCommand } from "@devicesdk/core";
import { createButtonDetector } from "./buttonEvents";

export type WireLocalRule =
	ConfigureLocalRulesCommand["payload"]["rules"][number];

export interface LocalRulesIo {
	isHigh(pin: number): boolean;
	set(pin: number, state: "high" | "low", rule: number): void;
}

/** Follows the local rules like the firmware does (`local_rules.h`). */
export class LocalRules {
	private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
	private readonly past = new Set<number>();
	private readonly buttons = new Map<number, (level: "high" | "low") => void>();

	constructor(
		private readonly rules: WireLocalRule[],
		private readonly io: LocalRulesIo,
	) {
		rules.forEach(({ when }, index) => {
			if (!("event" in when) || when.event === "high" || when.event === "low") {
				return;
			}
			const doubles = rules.some(
				(other) =>
					other.when.pin === when.pin &&
					"event" in other.when &&
					other.when.event === "double_click",
			);
			this.buttons.set(
				index,
				createButtonDetector(
					{
						pressed: when.pull === "down" ? "high" : "low",
						doubleClickMs: doubles ? 300 : 0,
						longPressMs: 600,
					},
					(event) => {
						if (event === when.event) this.fire(index);
					},
				),
			);
		});
	}

	digitalChanged(pin: number, level: "high" | "low"): void {
		this.rules.forEach(({ when }, index) => {
			if (when.pin !== pin || !("event" in when)) return;
			this.buttons.get(index)?.(level);
			if (when.event === level) this.fire(index);
		});
	}

	analogChanged(pin: number, value: number): void {
		this.rules.forEach(({ when }, index) => {
			if (when.pin !== pin || "event" in when) return;
			const past = "above" in when ? value > when.above : value < when.below;
			const fires = past && !this.past.has(index);
			if (past) this.past.add(index);
			else this.past.delete(index);
			if (fires) this.fire(index);
		});
	}

	stop(): void {
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
	}

	private fire(index: number): void {
		const { set, only_offline } = this.rules[index];
		// The simulator always has a server.
		if (only_offline) return;
		const state =
			set.state === "toggle"
				? this.io.isHigh(set.pin)
					? "low"
					: "high"
				: set.state;
		clearTimeout(this.timers.get(set.pin));
		this.io.set(set.pin, state, index);
		if (set.for_ms) {
			const end = state === "high" ? "low" : "high";
			this.timers.set(
				set.pin,
				setTimeout(() => this.io.set(set.pin, end, index), set.for_ms),
			);
		}
	}
}
