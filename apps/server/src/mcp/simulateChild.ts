import { writeFileSync } from "node:fs";
import type { DeviceCommandType } from "@devicesdk/core";
import {
	type CommandResponseSource,
	createHarness,
	type DeviceHarness,
	executeHarnessStep,
	type ScenarioStep,
} from "@devicesdk/core/harness";
import { installScriptModules } from "../foundation/scriptModules";
import { scanScript } from "../foundation/scriptValidator";
import {
	MAX_CALLS,
	MAX_COMMANDS,
	MAX_ERROR_CHARS,
	MAX_KV_KEYS,
	MAX_LOGS,
	MAX_MESSAGE_CHARS,
	MAX_PAYLOAD_CHARS,
	MAX_STATE,
	SIMULATION_RESULT_MARKER,
	type SimulationChildRequest,
	type SimulationCommandResponseSpec,
	type SimulationError,
	type SimulationResult,
	type SimulationStep,
} from "./simulationProtocol";

/**
 * Child-process entry point for `devicesdk_simulate`.
 *
 * Runs in a separate Bun process started by simulation.ts. It reads one JSON
 * request from stdin, blocks the common network globals, imports the user
 * bundle via a data URL and drives it with the headless harness. The parent
 * kills this process on timeout/overflow, so nothing here can stall the server.
 */

function clipText(value: string, max: number): string {
	return value.length <= max ? value : `${value.slice(0, max)}…[truncated]`;
}

function clipValue(value: unknown, max: number): unknown {
	let serialized: string;
	try {
		serialized = JSON.stringify(value) ?? String(value);
	} catch {
		try {
			serialized = String(value);
		} catch {
			return "[unserializable]";
		}
	}
	if (serialized.length <= max) return value;
	return clipText(serialized, max);
}

function emit(payload: unknown): void {
	writeFileSync(1, `\n${SIMULATION_RESULT_MARKER}${JSON.stringify(payload)}\n`);
}

/**
 * Best-effort network lockout. Documented as best effort, not a sandbox:
 * dynamic imports and filesystem APIs still exist inside the child process.
 */
function blockNetworkGlobals(): void {
	const names = ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"];
	for (const name of names) {
		try {
			Object.defineProperty(globalThis, name, {
				value: () => {
					throw new Error(`${name} is disabled inside devicesdk_simulate`);
				},
				// Read-only: reassigning in strict mode (class bodies) throws
				// instead of silently restoring network access.
				configurable: false,
				writable: false,
			});
		} catch {
			// Non-configurable global in this runtime; the parent timeout and
			// process isolation still bound the damage.
		}
	}
	// Bun's own process/socket helpers are the obvious way around the stubs
	// above. Disable the common ones; this remains best-effort, not a sandbox.
	const bun = (globalThis as { Bun?: Record<string, unknown> }).Bun;
	if (bun) {
		for (const name of ["spawn", "spawnSync", "serve", "connect", "listen"]) {
			try {
				bun[name] = () => {
					throw new Error(`Bun.${name} is disabled inside devicesdk_simulate`);
				};
			} catch {
				// Leave it; the hard timeout still applies.
			}
		}
	}
}

function toScenarioSteps(steps: SimulationStep[]): ScenarioStep[] {
	return steps.map((step) => {
		const out: ScenarioStep = {};
		if (step.connect) out.connect = true;
		if (step.disconnect) out.disconnect = true;
		if (step.message) out.message = step.message;
		if (step.tick !== undefined) out.tick = step.tick;
		if (step.call !== undefined) out.call = step.call;
		if (step.description) out.description = step.description;
		return out;
	});
}

async function run(input: SimulationChildRequest): Promise<SimulationResult> {
	const started = Date.now();
	const errors: SimulationError[] = [];

	const commandResponses: Record<string, CommandResponseSource> = {};
	for (const [type, spec] of Object.entries(input.commandResponses ?? {})) {
		commandResponses[type] = spec as CommandResponseSource;
	}

	const stepTimeoutMs = Math.max(
		100,
		Math.min(2000, Math.floor(input.timeoutMs / 2)),
	);
	installScriptModules();
	const scan = scanScript(input.script);
	const script =
		scan.ok && scan.language === "ts"
			? new Bun.Transpiler({ loader: "ts" }).transformSync(input.script)
			: input.script;
	const bundle = `data:text/javascript;base64,${Buffer.from(script).toString("base64")}`;

	let harness: DeviceHarness;
	try {
		harness = await createHarness({
			bundle,
			className: input.entrypoint,
			vars: input.vars,
			capabilities: input.capabilities as DeviceCommandType[] | undefined,
			commandResponses,
			devices: input.devices,
			stepTimeoutMs,
			name: input.deviceId ?? "simulation",
		});
	} catch (error) {
		return {
			ok: false,
			steps: 0,
			errors: [
				{
					step: 0,
					description: "load",
					message: clipText(
						error instanceof Error ? error.message : String(error),
						MAX_ERROR_CHARS,
					),
				},
			],
			logs: [],
			commands: [],
			calls: [],
			state: [],
			kv: {},
			truncated: {
				logs: false,
				commands: false,
				calls: false,
				state: false,
				kv: false,
			},
			durationMs: Date.now() - started,
		};
	}

	const steps = toScenarioSteps(input.steps);
	for (let i = 0; i < steps.length; i++) {
		try {
			await executeHarnessStep(harness, steps[i]);
		} catch (error) {
			errors.push({
				step: i,
				description: steps[i].description,
				message: clipText(
					error instanceof Error ? error.message : String(error),
					MAX_ERROR_CHARS,
				),
			});
			break;
		}
	}

	if (harness.connected) {
		try {
			await harness.disconnect();
		} catch (error) {
			errors.push({
				step: steps.length,
				description: "disconnect",
				message: clipText(
					error instanceof Error ? error.message : String(error),
					MAX_ERROR_CHARS,
				),
			});
		}
	}

	// Lifecycle/cron errors are caught by the harness (server parity) and must
	// still surface in the simulation report.
	for (const entry of harness.errors) {
		errors.push({
			step: 0,
			description: entry.hook + (entry.name ? `(${entry.name})` : ""),
			message: clipText(entry.message, MAX_ERROR_CHARS),
		});
	}

	const kvEntries = Object.entries(harness.kv);
	const clippedKv: Record<string, unknown> = {};
	for (const [key, value] of kvEntries.slice(0, MAX_KV_KEYS)) {
		clippedKv[key] = clipValue(value, MAX_MESSAGE_CHARS * 2);
	}

	return {
		ok: errors.length === 0,
		steps: steps.length,
		errors,
		logs: harness.logs.slice(0, MAX_LOGS).map((entry) => ({
			level: entry.level,
			message: clipText(entry.message, MAX_MESSAGE_CHARS),
			at: entry.at,
		})),
		commands: harness.commands.slice(0, MAX_COMMANDS).map((command) => ({
			id: command.id,
			type: command.type,
			payload: clipValue(command.payload, MAX_PAYLOAD_CHARS),
			at: command.at,
		})),
		calls: harness.calls.slice(0, MAX_CALLS).map((call) => ({
			...call,
			args: clipValue(call.args, MAX_PAYLOAD_CHARS),
		})),
		state: harness.state.slice(0, MAX_STATE).map((entry) => ({
			entityId: entry.entityId,
			value: clipValue(entry.value, MAX_MESSAGE_CHARS),
			at: entry.at,
		})),
		kv: clippedKv,
		truncated: {
			logs: harness.logs.length > MAX_LOGS,
			commands: harness.commands.length > MAX_COMMANDS,
			calls: harness.calls.length > MAX_CALLS,
			state: harness.state.length > MAX_STATE,
			kv: kvEntries.length > MAX_KV_KEYS,
		},
		durationMs: Date.now() - started,
	};
}

async function main(): Promise<void> {
	let input: SimulationChildRequest;
	try {
		input = JSON.parse(await Bun.stdin.text()) as SimulationChildRequest;
	} catch (error) {
		emit({
			fatal: `Invalid simulation input: ${error instanceof Error ? error.message : String(error)}`,
		});
		return;
	}

	try {
		blockNetworkGlobals();
		emit(await run(input));
	} catch (error) {
		emit({
			fatal: error instanceof Error ? error.message : String(error),
		});
	} finally {
		// A script may leave timers/sockets behind; exit as soon as the report
		// is flushed so the parent does not see a false timeout.
		process.exit(0);
	}
}

await main();
