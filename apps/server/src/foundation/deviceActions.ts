import {
	type CallableMethod,
	JS_IDENTIFIER_REGEX,
} from "@devicesdk/core/engine";
import { z } from "zod";
import { describeScriptError } from "../runtime/scriptErrors";
import type { DeviceMeta } from "../runtime/types";
import type { Env } from "../types";

/** Largest accepted `/call` or webhook body. */
export const ACTION_MAX_BODY_BYTES = 64 * 1024;
export const ACTION_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 5_000;

export const methodNameSchema = z
	.string()
	.max(64)
	.regex(JS_IDENTIFIER_REGEX, "must be a method name");

export interface ActionTarget {
	userId: string;
	projectId: string;
	projectSlug: string;
	deviceId: string;
	deviceSlug: string;
}

export type ActionOutcome =
	| { status: 200; body: { success: true; result: { value: unknown } } }
	| {
			status: 404 | 409 | 500 | 504;
			body: { success: false; error: string; code: string; hint?: string };
	  };

class ActionTimeoutError extends Error {}

function failure(
	status: 404 | 409 | 500 | 504,
	code: string,
	error: string,
	hint?: string,
): ActionOutcome {
	return { status, body: { success: false, error, code, hint } };
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new ActionTimeoutError()), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** The version that a call runs, or null when nothing is deployed. */
function deployedScript(env: Env, target: ActionTarget): DeviceMeta | null {
	const script = env.qb.db
		.query(
			`SELECT ds.version_id, ds.entrypoint
			 FROM devices d JOIN device_scripts ds ON ds.version_id = d.current_version_id
			 WHERE d.id = ?1`,
		)
		.get(target.deviceId) as { version_id: string; entrypoint: string } | null;
	return (
		script && {
			userId: target.userId,
			projectId: target.projectId,
			projectSlug: target.projectSlug,
			deviceId: target.deviceId,
			deviceSlug: target.deviceSlug,
			versionId: script.version_id,
			entrypointName: script.entrypoint,
		}
	);
}

/**
 * The methods of the deployed script that can be called. Null when the script
 * does not load, or does not answer because one of its handlers blocks it.
 */
export async function listDeviceMethods(
	env: Env,
	target: ActionTarget,
	timeoutMs = LIST_TIMEOUT_MS,
): Promise<CallableMethod[] | null> {
	const script = deployedScript(env, target);
	if (!script) return [];
	try {
		return await withTimeout(
			env.DEVICE.get(target.projectId, target.deviceId).listMethods(script),
			timeoutMs,
		);
	} catch {
		return null;
	}
}

/**
 * Runs one public method of a device's deployed script for an HTTP caller,
 * with the same rules as inter-device RPC (own class methods only, lifecycle
 * hooks blocked). The device may be offline: a method that only uses KV works,
 * one that sends a command fails with the script's own error.
 */
export async function callDeviceMethod(
	env: Env,
	target: ActionTarget,
	method: string,
	args: unknown[],
	timeoutMs = ACTION_TIMEOUT_MS,
): Promise<ActionOutcome> {
	const script = deployedScript(env, target);
	if (!script) {
		return failure(
			409,
			"no_deployed_script",
			"The device has no deployed script.",
			"Deploy one with `devicesdk deploy`.",
		);
	}

	let value: unknown;
	try {
		value = await withTimeout(
			env.DEVICE.get(target.projectId, target.deviceId).handleRemoteCall({
				methodName: method,
				args,
				// Counts as the first hop, like a call from another device.
				callDepth: 1,
				scriptMeta: script,
			}),
			timeoutMs,
		);
	} catch (error) {
		if (error instanceof ActionTimeoutError) {
			return failure(
				504,
				"action_timeout",
				`The method did not finish within ${timeoutMs / 1000} seconds. It may still be running.`,
			);
		}
		const code = (error as { code?: unknown } | null)?.code;
		if (code === "method_not_found") {
			return failure(
				404,
				"method_not_found",
				`The deployed script has no callable method "${method}".`,
				"Only methods defined on the device class can be called; lifecycle hooks (onMessage, onCron, ...) cannot.",
			);
		}
		return failure(
			500,
			"script_error",
			describeScriptError(error, {
				maxFrames: 0,
				redactPrefixes: [env.SCRIPTS.rootDir()],
			}),
			"The method threw. The device logs have the stack trace.",
		);
	}

	try {
		// Round trip so a BigInt, cycle or throwing toJSON is reported here.
		const json = JSON.stringify(value);
		return {
			status: 200,
			body: {
				success: true,
				result: { value: json === undefined ? null : JSON.parse(json) },
			},
		};
	} catch {
		return failure(
			500,
			"result_not_serializable",
			"The method finished, but its return value cannot be converted to JSON.",
		);
	}
}
