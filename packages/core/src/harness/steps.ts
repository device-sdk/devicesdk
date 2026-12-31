import type { DeviceHarness } from "./harness.js";
import type { RecordedCall, ScenarioStep } from "./types.js";

/**
 * Executes one declarative harness step (`connect` / `disconnect` / `message`
 * / `tick` / `call`). Single source of truth for the step vocabulary shared by
 * the CLI `devicesdk test` runner and the server-side simulation tool.
 *
 * A step with only `expect` (or a description) is a no-op here; expectations
 * are evaluated by the caller, which owns the surrounding report format.
 */
export async function executeHarnessStep(
	harness: DeviceHarness,
	step: ScenarioStep,
): Promise<void> {
	if (step.connect) {
		await harness.connect();
		return;
	}
	if (step.disconnect) {
		await harness.disconnect();
		return;
	}
	if (step.message) {
		await harness.message(step.message);
		return;
	}
	if (step.tick !== undefined) {
		await harness.tick(step.tick);
		return;
	}
	if (step.call !== undefined) {
		const call =
			typeof step.call === "string"
				? { method: step.call, args: [] }
				: { method: step.call.method, args: step.call.args ?? [] };
		await harness.call(call.method, call.args);
	}
}

export interface ScenarioRunFailure {
	step: number;
	description?: string;
	message: string;
}

export interface ScenarioRunResult {
	ok: boolean;
	steps: number;
	errors: ScenarioRunFailure[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function definedKeys(value: Record<string, unknown>): string[] {
	return Object.keys(value)
		.filter((key) => value[key] !== undefined)
		.sort();
}

function deepEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
			return false;
		}
		return a.every((item, i) => deepEqual(item, b[i]));
	}
	if (isPlainObject(a) && isPlainObject(b)) {
		// The board gets JSON, where an undefined field does not exist.
		const aKeys = definedKeys(a);
		const bKeys = definedKeys(b);
		if (aKeys.length !== bKeys.length) return false;
		return aKeys.every(
			(key, i) => key === bKeys[i] && deepEqual(a[key], b[key]),
		);
	}
	return false;
}

function describe(value: unknown): string {
	try {
		const json = JSON.stringify(value);
		return json === undefined ? String(value) : json;
	} catch {
		return String(value);
	}
}

function evaluateExpectation(
	expect: ScenarioStep["expect"],
	harness: DeviceHarness,
	output: {
		commands: { type: string; payload: unknown }[];
		calls: RecordedCall[];
		logs: { level: string; message: string }[];
	},
): string[] {
	if (!expect) return [];
	const failures: string[] = [];

	if (expect.commands) {
		const expected = expect.commands;
		const actual = output.commands;
		if (expected.length !== actual.length) {
			failures.push(
				`expected ${expected.length} command(s) [${expected.map((c) => c.type ?? "*").join(", ")}], got ${actual.length} [${actual.map((c) => c.type).join(", ")}]`,
			);
		} else {
			expected.forEach((want, i) => {
				const got = actual[i];
				if (want.type !== undefined && got.type !== want.type) {
					failures.push(
						`command[${i}]: expected type "${want.type}", got "${got.type}"`,
					);
					return;
				}
				if (
					want.payload !== undefined &&
					!deepEqual(want.payload, got.payload)
				) {
					failures.push(
						`command[${i}] (${got.type}): expected payload ${describe(want.payload)}, got ${describe(got.payload)}`,
					);
				}
			});
		}
	}

	if (expect.calls) {
		const show = (call: { device?: string; method?: string }) =>
			`${call.device ?? "*"}.${call.method ?? "*"}`;
		const expected = expect.calls;
		const actual = output.calls;
		if (expected.length !== actual.length) {
			failures.push(
				`expected ${expected.length} call(s) [${expected.map(show).join(", ")}], got ${actual.length} [${actual.map(show).join(", ")}]`,
			);
		} else {
			expected.forEach((want, i) => {
				const got = actual[i];
				if (
					(want.device !== undefined && want.device !== got.device) ||
					(want.method !== undefined && want.method !== got.method)
				) {
					failures.push(`call[${i}]: expected ${show(want)}, got ${show(got)}`);
				} else if (want.args !== undefined && !deepEqual(want.args, got.args)) {
					failures.push(
						`call[${i}] (${show(got)}): expected args ${describe(want.args)}, got ${describe(got.args)}`,
					);
				}
			});
		}
	}

	if (expect.logs) {
		for (const want of expect.logs) {
			const match = output.logs.some(
				(line) =>
					(want.level === undefined || line.level === want.level) &&
					line.message.includes(want.contains),
			);
			if (!match) {
				failures.push(
					`expected a ${want.level ?? "*"} log containing ${describe(want.contains)}; got ${describe(output.logs.map((l) => `${l.level}: ${l.message}`))}`,
				);
			}
		}
	}

	if (expect.state) {
		const last = harness.lastState;
		for (const [entity, value] of Object.entries(expect.state)) {
			if (!deepEqual(last[entity], value)) {
				failures.push(
					`state "${entity}": expected ${describe(value)}, got ${describe(last[entity])}`,
				);
			}
		}
	}

	if (expect.kv) {
		const kv = harness.kv;
		for (const [key, value] of Object.entries(expect.kv)) {
			if (!deepEqual(kv[key], value)) {
				failures.push(
					`kv "${key}": expected ${describe(value)}, got ${describe(kv[key])}`,
				);
			}
		}
	}

	return failures;
}

/**
 * Runs a declarative scenario (the same vocabulary as `devicesdk test`) and
 * evaluates its expectations. Handler errors recorded by the harness count as
 * step failures unless the step expects an error.
 */
export async function runHarnessScenario(
	harness: DeviceHarness,
	scenario: { steps: ScenarioStep[] },
): Promise<ScenarioRunResult> {
	const errors: ScenarioRunFailure[] = [];
	for (let i = 0; i < scenario.steps.length; i++) {
		const step = scenario.steps[i];
		const hasAction = ["connect", "disconnect", "message", "tick", "call"].some(
			(key) => (step as Record<string, unknown>)[key] !== undefined,
		);
		const commandStart = hasAction ? harness.commands.length : 0;
		const callStart = hasAction ? harness.calls.length : 0;
		const logStart = hasAction ? harness.logs.length : 0;
		const errorStart = hasAction ? harness.errors.length : 0;

		let thrown: Error | undefined;
		try {
			await executeHarnessStep(harness, step);
		} catch (error) {
			thrown = error instanceof Error ? error : new Error(String(error));
		}

		const recorded = harness.errors.slice(errorStart);
		const failures: string[] = [];
		const expectError = step.expect?.error;
		if (expectError !== undefined) {
			const messages = [
				...(thrown ? [thrown.message] : []),
				...recorded.map((entry) => entry.message),
			];
			const want =
				typeof expectError === "string"
					? expectError
					: (expectError.contains ?? "");
			if (messages.length === 0) {
				failures.push("expected the step to fail, but it succeeded");
			} else if (want && !messages.some((message) => message.includes(want))) {
				failures.push(
					`expected error containing ${describe(want)}, got ${describe(messages)}`,
				);
			}
		} else {
			if (thrown) failures.push(`step failed: ${thrown.message}`);
			for (const entry of recorded) {
				failures.push(
					`${entry.hook}${entry.name ? `(${entry.name})` : ""} failed: ${entry.message}`,
				);
			}
		}

		failures.push(
			...evaluateExpectation(step.expect, harness, {
				commands: harness.commands.slice(commandStart),
				calls: harness.calls.slice(callStart),
				logs: harness.logs.slice(logStart),
			}),
		);

		if (failures.length > 0) {
			errors.push({
				step: i,
				description: step.description,
				message: failures.join("; "),
			});
			break;
		}
	}
	return { ok: errors.length === 0, steps: scenario.steps.length, errors };
}
