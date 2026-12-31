/**
 * Wire protocol shared by `devicesdk_simulate`'s parent process and its
 * sandboxed child. Kept free of Bun/Node APIs so it can be bundled into the
 * child entry without pulling the parent runner (spawn, limits, slots) in.
 */

/** Marker the child writes once, after any script stdout noise. */
export const SIMULATION_RESULT_MARKER = "__DEVICESDK_SIMULATION_RESULT__";

/** Caps applied by the child before serialising its report. */
export const MAX_LOGS = 200;
export const MAX_COMMANDS = 200;
export const MAX_CALLS = 200;
export const MAX_STATE = 100;
export const MAX_KV_KEYS = 100;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_PAYLOAD_CHARS = 4000;
export const MAX_ERROR_CHARS = 2000;

export interface SimulationCommandResponseSpec {
	response?: { type: string; payload?: unknown };
	error?: string;
	timeout?: boolean;
	delayMs?: number;
}

export interface SimulationStep {
	connect?: true;
	disconnect?: true;
	message?: { type: string; payload?: unknown; id?: string };
	tick?: string | number;
	call?: string | { method: string; args?: unknown[] };
	description?: string;
}

export interface SimulationRequest {
	script: string;
	entrypoint?: string;
	steps: SimulationStep[];
	vars: Record<string, string>;
	commandResponses?: Record<string, SimulationCommandResponseSpec>;
	devices?: Record<string, Record<string, unknown>>;
	capabilities?: string[];
	timeoutMs?: number;
	deviceId: string;
}

export interface SimulationError {
	step: number;
	description?: string;
	message: string;
}

export interface SimulationLog {
	level: string;
	message: string;
	at: number;
}

export interface SimulationCommand {
	id: string;
	type: string;
	payload: unknown;
	at: number;
}

export interface SimulationCall {
	device: string;
	method: string;
	args: unknown;
	at: number;
}

export interface SimulationState {
	entityId: string;
	value: unknown;
	at: number;
}

export interface SimulationTruncated {
	logs: boolean;
	commands: boolean;
	calls: boolean;
	state: boolean;
	kv: boolean;
}

export interface SimulationResult {
	ok: boolean;
	steps: number;
	errors: SimulationError[];
	logs: SimulationLog[];
	commands: SimulationCommand[];
	calls: SimulationCall[];
	state: SimulationState[];
	kv: Record<string, unknown>;
	truncated: SimulationTruncated;
	durationMs: number;
}

/** Input the parent sends on stdin to the child. */
export interface SimulationChildRequest {
	script: string;
	entrypoint?: string;
	steps: SimulationStep[];
	vars: Record<string, string>;
	commandResponses: Record<string, SimulationCommandResponseSpec>;
	devices?: Record<string, Record<string, unknown>>;
	capabilities?: string[];
	timeoutMs: number;
	deviceId: string;
}
