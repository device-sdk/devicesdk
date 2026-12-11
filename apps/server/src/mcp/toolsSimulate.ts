import { DEVICE_COMMAND_TYPES, MAX_SCRIPT_SIZE_BYTES } from "@devicesdk/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hasScope, scopeHint } from "../foundation/scopes";
import { validateUserScript } from "../foundation/scriptValidator";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import {
	errorEnvelope,
	errorResult,
	successResult,
	toolResultFromLoopback,
} from "./errors";
import {
	acquireSimulationSlot,
	MAX_SIMULATION_TIMEOUT_MS,
	releaseSimulationSlot,
	runSimulation,
	type SimulationCommandResponseSpec,
	type SimulationStep,
} from "./simulation";
import {
	deviceIdParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

/** Input limits for one simulation (documented in the tool description). */
export const MAX_SIMULATION_STEPS = 50;
export const MAX_SIMULATION_VARS = 100;
export const MAX_SIMULATION_VAR_CHARS = 4096;
export const MAX_SIMULATION_CALL_ARGS = 20;

const commandResponseSchema = z.object({
	response: z
		.object({
			type: z.string().max(64),
			payload: z.unknown().optional(),
		})
		.optional()
		.describe("Response override; merged over the harness default."),
	error: z
		.string()
		.max(500)
		.optional()
		.describe("Answer with a command_error (rejects the call)."),
	timeout: z
		.boolean()
		.optional()
		.describe("Never answer until the command timeout elapses."),
	delayMs: z.number().int().min(0).max(1000).optional(),
});

const stepSchema = z
	.object({
		connect: z.literal(true).optional(),
		disconnect: z.literal(true).optional(),
		message: z
			.object({
				type: z.string().min(1).max(64),
				payload: z.unknown().optional(),
				id: z.string().max(64).optional(),
			})
			.optional(),
		tick: z.union([z.string().max(128), z.number().int()]).optional(),
		call: z
			.union([
				z.string().min(1).max(64),
				z.object({
					method: z.string().min(1).max(64),
					args: z.array(z.unknown()).max(MAX_SIMULATION_CALL_ARGS).optional(),
				}),
			])
			.optional(),
		description: z.string().max(200).optional(),
	})
	.superRefine((step, ctx) => {
		const actions = [
			step.connect,
			step.disconnect,
			step.message,
			step.tick,
			step.call,
		].filter((value) => value !== undefined);
		if (actions.length !== 1) {
			ctx.addIssue({
				code: "custom",
				message:
					"Each step needs exactly one action: connect, disconnect, message, tick or call.",
			});
		}
	});

const varsSchema = z
	.record(z.string().max(64), z.string().max(MAX_SIMULATION_VAR_CHARS))
	.refine((vars) => Object.keys(vars).length <= MAX_SIMULATION_VARS, {
		message: `At most ${MAX_SIMULATION_VARS} vars per simulation.`,
	});

interface SimulateArgs {
	projectId: string;
	deviceId: string;
	script?: string;
	entrypoint?: string;
	steps?: SimulationStep[];
	vars?: Record<string, string>;
	commandResponses?: Record<string, SimulationCommandResponseSpec>;
	capabilities?: (typeof DEVICE_COMMAND_TYPES)[number][];
	timeoutMs?: number;
}

/**
 * Picks the entrypoint class: the requested name when given, otherwise the
 * bundle's only named export (or its default export). Mirrors what the build
 * pipeline guarantees - one named export matching `className`.
 */
function pickEntrypoint(
	exports: string[],
	requested: string | undefined,
): { ok: true; entrypoint?: string } | { ok: false; message: string } {
	const named = exports.filter((name) => name !== "default");
	if (requested) {
		if (exports.includes(requested) || exports.includes("default")) {
			return { ok: true, entrypoint: requested };
		}
		return {
			ok: false,
			message: `The script does not export "${requested}" (exports found: ${exports.join(", ") || "none"}).`,
		};
	}
	if (named.length === 1) return { ok: true, entrypoint: named[0] };
	if (named.length === 0 && exports.includes("default")) {
		return { ok: true };
	}
	return {
		ok: false,
		message:
			named.length === 0
				? "The script exports no class; provide a bundled device-script module."
				: `The script exports several classes (${named.join(", ")}); pass \`entrypoint\` with the one from devicesdk.ts.`,
	};
}

/**
 * Registers `devicesdk_simulate` (plans/016 F3.3): runs the script in the
 * headless harness inside an isolated child process and returns everything it
 * would have done - logs, commands, emitted state and KV. It never touches a
 * device, the network or the production database.
 */
export function registerSimulateTool(
	server: McpServer,
	helpers: ToolHelpers,
	deps: ToolDeps,
): void {
	const { guarded } = helpers;
	const { scopes } = deps;

	server.registerTool(
		"devicesdk_simulate",
		{
			title: TOOL_ANNOTATIONS.devicesdk_simulate.title,
			description: scopedDescription(
				"devicesdk_simulate",
				"Run a device script against a headless harness with no hardware, no network and no database: " +
					"pass `script` (bundled JavaScript, like upload_script) or omit it to simulate the currently " +
					"deployed version, then supply ordered `steps` (connect/message/tick/call/disconnect). Returns " +
					"the logs, commands it would send, emitted state and final KV, per-step errors and duration. " +
					"The script runs in an isolated, killed-on-timeout process; `fetch`/`WebSocket` are blocked. " +
					"Use it to validate a change before devicesdk_upload_script. Never affects a real device.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				script: z
					.string()
					.min(1)
					.max(MAX_SCRIPT_SIZE_BYTES)
					.optional()
					.describe(
						`Bundled JavaScript (max ${MAX_SCRIPT_SIZE_BYTES} bytes), as accepted by devicesdk_upload_script. Omit to simulate the deployed script.`,
					),
				entrypoint: z
					.string()
					.min(1)
					.max(64)
					.optional()
					.describe(
						"Exported class name (className in devicesdk.ts). Optional when the bundle exports exactly one class or a default export.",
					),
				steps: z
					.array(stepSchema)
					.max(MAX_SIMULATION_STEPS)
					.optional()
					.describe(
						`Ordered steps (max ${MAX_SIMULATION_STEPS}). Defaults to [{ "connect": true }]. Each step has exactly one of connect, disconnect, message, tick or call.`,
					),
				vars: varsSchema
					.optional()
					.describe("Project env vars visible as this.env.VARS."),
				commandResponses: z
					.record(z.string().max(64), commandResponseSchema)
					.optional()
					.describe(
						"Programmable responses keyed by command type (response, error, timeout, delayMs).",
					),
				capabilities: z
					.array(z.enum(DEVICE_COMMAND_TYPES))
					.max(DEVICE_COMMAND_TYPES.length)
					.optional()
					.describe(
						"Command types the simulated firmware implements. Defaults to all; others fail with command_not_supported.",
					),
				timeoutMs: z
					.number()
					.int()
					.min(250)
					.max(MAX_SIMULATION_TIMEOUT_MS)
					.optional()
					.describe(
						`Hard wall-clock limit (default 5000, max ${MAX_SIMULATION_TIMEOUT_MS}).`,
					),
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_simulate,
			annotations: TOOL_ANNOTATIONS.devicesdk_simulate,
		},
		guarded("devicesdk_simulate", async (args: SimulateArgs) => {
			let script = args.script;
			let scriptSource: "inline" | "deployed" = "inline";
			let versionId: string | null = null;

			if (script === undefined) {
				if (!hasScope(scopes, "read")) {
					return errorResult(
						errorEnvelope("insufficient_scope", {
							message: "Reading the deployed script needs the `read` scope.",
							hint: scopeHint("read", scopes),
							details: { required: ["read"], granted: scopes },
						}),
					);
				}
				const segments = [
					"v1",
					"projects",
					args.projectId,
					"devices",
					args.deviceId,
					"script",
				];
				const res = await helpers.rest("devicesdk_simulate", "GET", segments);
				if (res.status === 404) {
					// 404 with no_script_uploaded means the device exists but has
					// no version; any other 404 is a missing project/device and
					// must keep the loopback's not_found/invalid_slug envelope.
					const body = res.body as { code?: string } | undefined;
					if (body?.code === "no_script_uploaded") {
						return errorResult(
							errorEnvelope("invalid_request", {
								message:
									"No script is deployed for this device and no `script` was provided.",
								hint: "Pass `script` with the bundled JavaScript, or deploy a version first with devicesdk_upload_script.",
							}),
						);
					}
					return toolResultFromLoopback(res, segments);
				}
				if (res.status !== 200) {
					return toolResultFromLoopback(res, segments);
				}
				const body = res.body as {
					success?: boolean;
					result?: { version_id?: string | null; script?: string };
				};
				if (!body?.success || typeof body.result?.script !== "string") {
					return errorResult(
						errorEnvelope("internal_error", {
							message: "The server returned an unexpected script response.",
						}),
					);
				}
				script = body.result.script;
				versionId = body.result.version_id ?? null;
				scriptSource = "deployed";
			}

			if (script.length === 0) {
				return errorResult(
					errorEnvelope("invalid_request", {
						message: "The script is empty.",
						hint: "Pass the bundled JavaScript produced by `devicesdk build`.",
					}),
				);
			}
			const scriptBytes = new TextEncoder().encode(script).length;
			if (scriptBytes > MAX_SCRIPT_SIZE_BYTES) {
				return errorResult(
					errorEnvelope("invalid_request", {
						message: `The script is ${scriptBytes} bytes, over the ${MAX_SCRIPT_SIZE_BYTES}-byte limit.`,
						hint: "Trim dependencies and rebuild; the upload endpoint enforces the same limit.",
						details: { bytes: scriptBytes, limit_bytes: MAX_SCRIPT_SIZE_BYTES },
					}),
				);
			}

			let exports: string[];
			try {
				exports = new Bun.Transpiler({ loader: "js" }).scan(script).exports;
			} catch (error) {
				return errorResult(
					errorEnvelope("invalid_request", {
						message: `The script failed to parse: ${error instanceof Error ? error.message : String(error)}`,
						hint: "Build the TypeScript project with `devicesdk build` and pass the bundle output.",
					}),
				);
			}
			const picked = pickEntrypoint(exports, args.entrypoint);
			if (!picked.ok) {
				return errorResult(
					errorEnvelope("invalid_request", {
						message: picked.message,
						hint: "Use the exact className from devicesdk.ts, or fix the bundle's exports.",
						details: { exports: exports.slice(0, 50) },
					}),
				);
			}
			const validation = await validateUserScript(
				script,
				picked.entrypoint ?? "default",
			);
			if (!validation.valid) {
				return errorResult(
					errorEnvelope("invalid_request", {
						message:
							validation.errors[0] ?? "The script did not pass validation.",
						hint: "Fix the script and rebuild; devicesdk_upload_script runs the same validation.",
						details: {
							errors: validation.errors,
							warnings: validation.warnings,
						},
					}),
				);
			}

			if (!acquireSimulationSlot()) {
				return errorResult(
					errorEnvelope("rate_limited", {
						message:
							"Two simulations are already running on this server; retry shortly.",
						details: { bucket: "simulations", retry_after_seconds: 1 },
					}),
				);
			}

			try {
				const outcome = await runSimulation({
					script,
					entrypoint: picked.entrypoint,
					steps: args.steps?.length ? args.steps : [{ connect: true }],
					vars: args.vars ?? {},
					commandResponses: args.commandResponses,
					capabilities: args.capabilities,
					timeoutMs: args.timeoutMs,
					deviceId: args.deviceId,
				});

				if (!outcome.ok) {
					return errorResult(
						errorEnvelope(outcome.code, {
							message: outcome.message,
							hint:
								outcome.code === "simulation_timeout"
									? "Reduce the number of steps or raise timeoutMs (max 15000), and check the script for a synchronous loop."
									: "Check the script and step arguments, then retry.",
							details: outcome.details,
						}),
					);
				}

				return successResult({
					success: true,
					result: {
						project_id: args.projectId,
						device_id: args.deviceId,
						script_source: scriptSource,
						version_id: versionId,
						script_bytes: scriptBytes,
						...outcome.result,
						// Everything the script produced is user/device data.
						content_trust: "untrusted",
						untrusted_fields: ["logs", "commands", "state", "kv", "errors"],
					},
				});
			} finally {
				releaseSimulationSlot();
			}
		}),
	);
}
