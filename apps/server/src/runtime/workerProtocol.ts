import type { DeviceCommand, DeviceResponse } from "@devicesdk/core";
import type { CallableMethod } from "@devicesdk/core/engine";
import type { FirmwareCapabilityMatrix } from "../foundation/firmwareCapabilities";

/** Calls the server makes on a script worker; each one gets a `result`. */
export interface WorkerCalls {
	load: {
		args: [
			options: {
				scriptsRoot: string;
				url: string;
				className: string;
				name: string;
				firmware: FirmwareCapabilityMatrix | null;
			},
		];
		result: undefined;
	};
	connect: { args: []; result: undefined };
	disconnect: { args: []; result: undefined };
	fireDueCrons: { args: [now: number]; result: string[] };
	nextCronFireAt: { args: []; result: number | null };
	invokeRemote: {
		args: [method: string, args: unknown[], callDepth: number];
		result: unknown;
	};
	methods: { args: []; result: CallableMethod[] };
	flush: { args: []; result: undefined };
}

/** Calls a script worker makes on the server. */
export interface HostCalls {
	kvGet: { args: [key: string]; result: string | undefined };
	kvPut: { args: [key: string, value: string]; result: undefined };
	kvDelete: { args: [key: string]; result: boolean };
	vars: { args: []; result: Record<string, string> };
	bridge: {
		args: [device: string, method: string, args: unknown[], callDepth: number];
		result: unknown;
	};
}

type CallMessage<Calls> = {
	[K in keyof Calls]: {
		type: "call";
		id: number;
		method: K;
		args: Calls[K] extends { args: infer A } ? A : never;
	};
}[keyof Calls];

/** An error that crossed the thread boundary. */
export interface WireError {
	name: string;
	message: string;
	stack?: string;
	code?: string;
	hint?: string;
	docs?: string;
}

export type ResultMessage =
	| { type: "result"; id: number; value: unknown }
	| { type: "result"; id: number; error: WireError };

export type ToWorker =
	| CallMessage<WorkerCalls>
	| ResultMessage
	| { type: "receive"; message: DeviceResponse }
	| { type: "firmware"; matrix: FirmwareCapabilityMatrix | null }
	| { type: "alive"; alive: boolean }
	| { type: "rejectPending"; reason: string }
	| { type: "ping" };

export type FromWorker =
	| CallMessage<HostCalls>
	| ResultMessage
	| { type: "send"; command: DeviceCommand; expectsResponse: boolean }
	| { type: "log"; level: string; message: string }
	| { type: "state"; entityId: string; value: unknown }
	| {
			type: "scriptError";
			hook: string;
			name?: string;
			message: string;
			error: WireError;
	  }
	| { type: "scriptCrashed"; error: WireError }
	| { type: "usage"; messagesOut?: number; cronFires?: number }
	| {
			type: "serverLog";
			level: "debug" | "info" | "warn" | "error";
			message: string;
			context?: Record<string, unknown>;
			error?: WireError;
	  }
	| { type: "pong" };

export function toWireError(error: unknown): WireError {
	if (!(error instanceof Error)) {
		let message = "Unknown error (unstringifiable value)";
		try {
			message = String(error);
		} catch {
			// A null-prototype object has no toString.
		}
		return { name: "Error", message };
	}
	// Any of these can be a getter that a script defined.
	const read = (
		key: "name" | "message" | "stack" | "code" | "hint" | "docs",
	) => {
		try {
			const value = (error as unknown as Record<string, unknown>)[key];
			return typeof value === "string" ? value : undefined;
		} catch {
			return undefined;
		}
	};
	return {
		name: read("name") ?? "Error",
		message: read("message") ?? "",
		stack: read("stack"),
		code: read("code"),
		hint: read("hint"),
		docs: read("docs"),
	};
}

export function fromWireError(wire: WireError): Error {
	const error = new Error(wire.message);
	error.name = wire.name;
	error.stack = wire.stack ?? `${wire.name}: ${wire.message}`;
	for (const key of ["code", "hint", "docs"] as const) {
		if (wire[key] !== undefined) Object.assign(error, { [key]: wire[key] });
	}
	return error;
}

/** Matches the results of the calls made to the other thread. */
export class PendingCalls {
	private nextId = 1;
	private readonly pending = new Map<
		number,
		{ resolve: (value: unknown) => void; reject: (error: unknown) => void }
	>();

	/** `post` sends the call; it throws when the arguments cannot be copied. */
	start(post: (id: number) => void): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			try {
				post(id);
			} catch (error) {
				this.pending.delete(id);
				reject(copyError(error));
			}
		});
	}

	settle(message: ResultMessage): void {
		const call = this.pending.get(message.id);
		if (!call) return;
		this.pending.delete(message.id);
		if ("error" in message) call.reject(fromWireError(message.error));
		else call.resolve(message.value);
	}

	rejectAll(error: Error): void {
		const calls = [...this.pending.values()];
		this.pending.clear();
		for (const call of calls) call.reject(error);
	}
}

/** Runs a call of the other thread and posts its result. */
export async function answerCall(
	id: number,
	run: () => Promise<unknown>,
	post: (message: ResultMessage) => void,
): Promise<void> {
	try {
		const value = await run();
		try {
			post({ type: "result", id, value });
		} catch (error) {
			throw copyError(error);
		}
	} catch (error) {
		post({ type: "result", id, error: toWireError(error) });
	}
}

/** Explains a failed structured clone in terms of the script. */
function copyError(error: unknown): unknown {
	if ((error as { name?: string } | null)?.name !== "DataCloneError") {
		return error;
	}
	return new Error(
		"Arguments and results of calls between devices are copied, so they cannot contain functions or other values that have no copy.",
	);
}
