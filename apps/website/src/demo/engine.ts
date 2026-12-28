import type { DeviceEntrypoint, DeviceResponse, LocalRule } from "@devicesdk/core";
import { nextCronTime } from "../../../../packages/core/src/engine/cron";

/** The commands that the scripts of the demo use. */
interface DemoSender {
	configureGpioInputMonitoring(pin: number, enable: boolean, pull?: string, debounceMs?: number): Promise<void>;
	configureFailsafe(timeoutMs: number, outputs: Record<number, "high" | "low">): Promise<void>;
	setLocalRules(rules: LocalRule[]): Promise<void>;
	setGpioState(pin: number, state: "high" | "low"): Promise<void>;
	getPinState(pin: number, mode: "analog" | "digital"): Promise<DeviceResponse>;
	emitState(entity: string, value: unknown): Promise<void>;
}

export interface ScriptFile {
	source: string;
	create: (env: unknown) => DeviceEntrypoint;
}

export interface Hooks {
	/** Shows a message on its way. Resolves when it arrives. */
	travel(from: "board" | "server", text: string): Promise<void>;
	/** The script is at this line, from 0. */
	atLine(line: number): void;
	/** The script has nothing more to do for now. */
	idle(): void;
	/** An output of the board changed. */
	output(pin: number, high: boolean): void;
	/** The value of an analog input. */
	analog(pin: number): number;
	/** The script published a value. */
	state(entity: string, value: unknown): void;
}

const never = () => new Promise<never>(() => {});
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The first line that has `text`, or -1. */
function lineOf(source: string, text: string): number {
	return source.split("\n").findIndex((line) => line.includes(text));
}

/** The line that made this call. The next one below `after` wins a tie. */
function lineOfCall(source: string, method: string, args: unknown[], after: number): number {
	const names = new Map<string, string>();
	for (const [, name, value] of source.matchAll(/const (\w+) = (\d+);/g)) names.set(value, name);
	let best = -1;
	let bestScore = -1;
	source.split("\n").forEach((line, index) => {
		if (!line.includes(`.${method}(`)) return;
		let score = index > after ? 0.5 : 0;
		for (const arg of args) {
			if (typeof arg === "string" && line.includes(`"${arg}"`)) score++;
			if (typeof arg === "number" && line.includes(names.get(String(arg)) ?? "\n")) score++;
		}
		if (score > bestScore) {
			best = index;
			bestScore = score;
		}
	});
	return best;
}

/**
 * One board and its script. The script is the real one of examples/gallery:
 * only the board, the network and the speed of time are simulated here.
 */
export class DemoDevice {
	readonly inputs = new Map<number, "high" | "low">();
	private readonly outputs = new Map<number, "high" | "low">();
	private rules: LocalRule[] = [];
	private script: DeviceEntrypoint | null = null;
	/** Changes when the server stops, so that the calls of the old script end. */
	private session = 0;
	private queue: Promise<void> = Promise.resolve();
	private quiet = true;
	private line = -1;

	constructor(
		private readonly file: ScriptFile,
		private readonly hooks: Hooks,
	) {}

	/** The server starts the script and the board connects. */
	connect(): Promise<void> {
		this.session++;
		this.queue = Promise.resolve();
		this.script = this.file.create({ DEVICE: this.sender(this.session) });
		return this.run(async (script) => {
			this.quiet = true;
			await script.onDeviceConnect();
			this.quiet = false;
		});
	}

	disconnect(): void {
		this.session++;
		this.script = null;
		this.hooks.idle();
	}

	get online(): boolean {
		return this.script !== null;
	}

	/** The state of an output before the page opened. */
	preset(pin: number, state: "high" | "low"): void {
		this.outputs.set(pin, state);
	}

	/** Something changed at an input. */
	async input(pin: number, state: "high" | "low"): Promise<void> {
		this.inputs.set(pin, state);
		await this.report(
			{ type: "gpio_state_changed", payload: { pin, state } } as DeviceResponse,
			`gpio_state_changed, pin ${pin} ${state}`,
		);
	}

	/** A click. The board follows its local rules, with or without a server. */
	async click(pin: number): Promise<void> {
		for (const [index, { when, set }] of this.rules.entries()) {
			if (when.pin !== pin || !("event" in when) || when.event !== "click") continue;
			const high = set.state === "toggle" ? this.outputs.get(set.pin) !== "high" : set.state === "high";
			const state = high ? "high" : "low";
			this.setOutput(set.pin, state);
			await this.report(
				{ type: "local_rule", payload: { rule: index, pin: set.pin, state } } as DeviceResponse,
				`local_rule ${index}, pin ${set.pin} ${state}`,
			);
		}
	}

	/** Calls a public method of the script, as the dashboard does. */
	call(method: string, ...args: unknown[]): Promise<void> {
		return this.run(async (script) => {
			this.show(lineOf(this.file.source, `async ${method}(`));
			await pause(450);
			await (script as unknown as Record<string, (...args: unknown[]) => unknown>)[method](...args);
		});
	}

	/** Runs the crons that are due at this minute. */
	async minute(now: number): Promise<void> {
		for (const [name, expression] of Object.entries(this.script?.crons ?? {})) {
			if (nextCronTime(expression, now - 60_000) !== now) continue;
			await this.run(async (script) => {
				await (script.onCron as (name: string) => unknown).call(script, name);
			});
		}
	}

	private async report(message: DeviceResponse, text: string): Promise<void> {
		if (!this.script) return;
		const { session } = this;
		await this.hooks.travel("board", text);
		if (session !== this.session) return;
		await this.run(async (script) => {
			this.show(lineOf(this.file.source, "async onMessage("));
			await pause(350);
			await (script.onMessage as (message: DeviceResponse) => unknown).call(script, message);
		});
	}

	/** One event at a time, as on the server. */
	private run(job: (script: DeviceEntrypoint) => Promise<void>): Promise<void> {
		const { script, session } = this;
		if (!script) return Promise.resolve();
		this.queue = this.queue.then(async () => {
			this.line = -1;
			await job(script);
			if (session === this.session && this.line >= 0) {
				await pause(350);
				this.hooks.idle();
			}
		});
		return this.queue;
	}

	private show(line: number): void {
		if (this.quiet || line < 0) return;
		this.line = line;
		this.hooks.atLine(line);
	}

	private setOutput(pin: number, state: "high" | "low"): void {
		if (this.outputs.get(pin) === state) return;
		this.outputs.set(pin, state);
		this.hooks.output(pin, state === "high");
	}

	private sender(session: number): DemoSender {
		const step = async (method: string, args: unknown[], text?: string) => {
			if (session !== this.session) return never();
			this.show(lineOfCall(this.file.source, method, args, this.line));
			if (this.quiet) return;
			if (text) await this.hooks.travel("server", text);
			else await pause(300);
			if (session !== this.session) return never();
		};
		return {
			configureGpioInputMonitoring: (pin) => step("configureGpioInputMonitoring", [pin]),
			configureFailsafe: () => step("configureFailsafe", []),
			setLocalRules: async (rules) => {
				await step("setLocalRules", []);
				this.rules = rules;
			},
			setGpioState: async (pin, state) => {
				await step("setGpioState", [pin, state], `set_gpio_state, pin ${pin} ${state}`);
				this.setOutput(pin, state);
			},
			getPinState: async (pin, mode) => {
				await step("getPinState", [pin, mode], `get_pin_state, pin ${pin}`);
				const value =
					mode === "analog"
						? this.hooks.analog(pin)
						: (this.inputs.get(pin) ?? this.outputs.get(pin) ?? "low");
				if (!this.quiet) await this.hooks.travel("board", `pin_state_update, pin ${pin} is ${value}`);
				if (session !== this.session) return never();
				return { type: "pin_state_update", payload: { pin, mode, value } } as DeviceResponse;
			},
			emitState: async (entity, value) => {
				await step("emitState", [entity]);
				this.hooks.state(entity, value);
			},
		};
	}
}
