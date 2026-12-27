import {
	type AlertDeclaration,
	type DeviceCommandType,
	ENV_VAR_KEY_REGEX,
} from "@devicesdk/core";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { versionAlertsSchema } from "../endpoints/devices/alertRules";
import {
	commandPayloadBytes,
	MAX_COMMAND_PAYLOAD_BYTES,
} from "../foundation/commandPayload";
import { requiresConfirmation } from "../foundation/commandSafety";
import {
	JS_IDENTIFIER_REGEX,
	MAX_SCRIPT_SIZE_BYTES,
	RESOURCE_LIMITS,
} from "../foundation/consts";
import { hasScope } from "../foundation/scopes";
import { validateUserScript } from "../foundation/scriptValidator";
import {
	attachNotices,
	commandPlan,
	confirmationPlan,
	deployPlan,
	ignoredControlNotices,
	uploadPlan,
} from "./actionPlans";
import { COMMAND_TYPES, scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import { errorEnvelope, errorResult } from "./errors";
import {
	deviceIdParam,
	planTokenParam,
	projectIdParam,
	slugRegex,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

/** Hard cap per batch call: the project's device limit, whichever is lower. */
const MAX_BATCH_DEVICES = RESOURCE_LIMITS.maxDevicesPerProject;
/** Aggregate script size per batch call (bounded memory for validation). */
const MAX_BATCH_SCRIPT_BYTES = 4 * 1024 * 1024;

/**
 * Mutating and physical tools (scopes `write` and `hardware`). The action
 * tools implement plans: dry_run and a missing confirm both answer with what
 * would happen, and only a confirmed call reaches the REST route.
 */
/** Prefix a plan/confirm list with the plan token binding (plans/025). */
function devicePlanState(
	snapshot: Awaited<ReturnType<ToolHelpers["fetchDeviceSnapshot"]>>,
): Record<string, unknown> {
	return { device: snapshot.snapshot, lookup: snapshot.lookup };
}

export function registerWriteTools(
	server: McpServer,
	helpers: ToolHelpers,
	deps: ToolDeps,
): void {
	const {
		call,
		rest,
		guarded,
		fetchDeviceSnapshot,
		issuePlanToken,
		requirePlanToken,
	} = helpers;
	const { scopes } = deps;

	// --- Mutating tools --------------------------------------------------

	server.registerTool(
		"devicesdk_env_set",
		{
			title: TOOL_ANNOTATIONS.devicesdk_env_set.title,
			description: scopedDescription(
				"devicesdk_env_set",
				"Set one or more environment variables on a project. Values become visible to " +
					"the device script via this.env.VARS.get(key). Mark values secret with the " +
					"`secret` flag: secret values are encrypted at rest and never returned by the API.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				vars: z
					.record(z.string(), z.string())
					.describe("Map of KEY (uppercase, digits, underscores) to value."),
				secret: z
					.union([
						z.boolean(),
						z.array(z.string()),
						z.record(z.string(), z.boolean()),
					])
					.optional()
					.describe(
						"Mark vars secret: true/false for all vars in this call, an array of keys, or a per-key map.",
					),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_env_set,
			annotations: TOOL_ANNOTATIONS.devicesdk_env_set,
		},
		guarded(
			"devicesdk_env_set",
			async ({
				projectId,
				vars,
				secret,
			}: {
				projectId: string;
				vars: Record<string, string>;
				secret?: boolean | string[] | Record<string, boolean>;
			}) =>
				call("devicesdk_env_set", "PUT", ["v1", "projects", projectId, "env"], {
					body: { vars, ...(secret !== undefined ? { secret } : {}) },
				}),
		),
	);

	server.registerTool(
		"devicesdk_env_delete",
		{
			title: TOOL_ANNOTATIONS.devicesdk_env_delete.title,
			description: scopedDescription(
				"devicesdk_env_delete",
				"Delete a single environment variable key from a project. Destructive: the " +
					"stored value is removed and cannot be read back afterwards.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				// Same charset the REST endpoint enforces (ENV_VAR_KEY_REGEX in
				// @devicesdk/core); the key is a URL path segment in the loopback,
				// so anything outside it is rejected here, before it can reach
				// `new URL(...)`.
				key: z.string().regex(ENV_VAR_KEY_REGEX),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_env_delete,
			annotations: TOOL_ANNOTATIONS.devicesdk_env_delete,
		},
		guarded(
			"devicesdk_env_delete",
			async ({ projectId, key }: { projectId: string; key: string }) =>
				call("devicesdk_env_delete", "DELETE", [
					"v1",
					"projects",
					projectId,
					"env",
					key,
				]),
		),
	);

	server.registerTool(
		"devicesdk_send_command",
		{
			title: TOOL_ANNOTATIONS.devicesdk_send_command.title,
			description: scopedDescription(
				"devicesdk_send_command",
				"Send a hardware command to a connected device and wait for its response " +
					"(GPIO, PWM, I2C, SPI, UART, display, watchdog, reboot, and OneWire/DHT sensor " +
					"reads: onewire_search, onewire_read_temp, dht_read, counter_read). Fails with " +
					"`device_offline` (503) if the device isn't connected, `device_timeout` (504) " +
					"if it doesn't answer in time, and `command_not_supported` (400) when the " +
					"firmware did not announce that command. Disruptive commands (reboot, " +
					"watchdog_configure) return a plan with a single-use plan_token unless called " +
					"with confirm: true AND that plan_token; pass dry_run: true to validate and " +
					"get a plan_token without touching the device.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				type: z
					.enum(COMMAND_TYPES)
					.describe("Command type - see the device command reference docs."),
				payload: z
					.record(z.string(), z.unknown())
					.optional()
					.describe("Command-specific payload object (max 4KB serialized)."),
				dry_run: z
					.boolean()
					.optional()
					.describe(
						"Validate and return the plan (capabilities, connected state, effects) without sending anything.",
					),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required for disruptive commands (reboot, watchdog_configure). A UX guard, not a security control: the hardware scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_send_command,
			annotations: TOOL_ANNOTATIONS.devicesdk_send_command,
		},
		guarded(
			"devicesdk_send_command",
			async ({
				projectId,
				deviceId,
				type,
				payload,
				dry_run,
				confirm,
				plan_token,
			}: {
				projectId: string;
				deviceId: string;
				type: DeviceCommandType;
				payload?: Record<string, unknown>;
				dry_run?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				const dryRun = dry_run === true;
				const disruptive = requiresConfirmation(type);
				const confirmed = confirm === true;
				const actionArgs = {
					projectId,
					deviceId,
					type,
					payload: payload ?? {},
				};

				// A dry run never touches the device; a disruptive command without
				// confirm returns the same plan so the agent can ask the user first.
				if (dryRun || (disruptive && !confirmed)) {
					const fetched = await fetchDeviceSnapshot(projectId, deviceId);
					const { snapshot, lookup } = fetched;
					// "Does not exist" is not a plan: it is a 404 for the caller.
					if (lookup === "not_found") {
						return errorResult(
							errorEnvelope("not_found", {
								message: "Project or device not found.",
								details: { projectId, deviceId },
							}),
						);
					}
					const body = payload ?? {};
					const payloadBytes = commandPayloadBytes(body);
					const planToken = await issuePlanToken(
						"devicesdk_send_command",
						actionArgs,
						devicePlanState(fetched),
					);
					return commandPlan({
						projectId,
						deviceId,
						type,
						payload: body,
						device: snapshot,
						lookup,
						payloadValid: payloadBytes <= MAX_COMMAND_PAYLOAD_BYTES,
						payloadBytes,
						dryRun,
						requiresConfirmation: disruptive && !confirmed,
						planToken,
					});
				}

				if (disruptive && confirmed) {
					const fetched = await fetchDeviceSnapshot(projectId, deviceId);
					const denied = await requirePlanToken(
						"devicesdk_send_command",
						actionArgs,
						devicePlanState(fetched),
						plan_token,
					);
					if (denied) return denied;
					if (fetched.lookup === "not_found") {
						return errorResult(
							errorEnvelope("not_found", {
								message: "Project or device not found.",
								details: { projectId, deviceId },
							}),
						);
					}
				}

				const notices = !disruptive
					? ignoredControlNotices({
							confirm,
							planToken: plan_token,
							confirmMessage:
								"confirm: true was ignored: this command does not require confirmation and was executed directly.",
						})
					: [];
				return call(
					"devicesdk_send_command",
					"POST",
					["v1", "projects", projectId, "devices", deviceId, "command"],
					{ body: { type, payload: payload ?? {} } },
					notices.length > 0
						? (body) => attachNotices(body, notices)
						: undefined,
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_upload_script",
		{
			title: TOOL_ANNOTATIONS.devicesdk_upload_script.title,
			description: scopedDescription(
				"devicesdk_upload_script",
				"Upload a new script version for a device and deploy it immediately; this " +
					"restarts the device, which reconnects and runs the new script. `script` " +
					"is one JavaScript or TypeScript file that may import only `@devicesdk/core` " +
					"(and its `/i2c`, `/nextion`, `/devices/*` modules) and Node.js modules; build " +
					"projects with several files or other packages with `devicesdk build` first. " +
					"Types are not checked. When the device is connected, " +
					"call dry_run: true, show the user the plan, then call again with confirm: true " +
					"and the plan_token from that plan; dry_run validates the script and returns " +
					"the plan without storing anything. Writing a " +
					"script needs only the `write` scope, and `write` can run code on your devices " +
					"- grant it only to agents you trust with your scripts.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				script: z.string().min(1).describe("JavaScript or TypeScript source."),
				entrypoint: z
					.string()
					.min(1)
					.max(255)
					.describe(
						"Exported class name to instantiate (a valid JS identifier).",
					),
				message: z
					.string()
					.max(500)
					.optional()
					.describe("Optional version note shown in devicesdk_list_versions."),
				alerts: versionAlertsSchema,
				dry_run: z
					.boolean()
					.optional()
					.describe(
						"Validate the script and return the deploy plan without storing a version.",
					),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required when the device is connected (the upload restarts it), with the plan_token from the plan. A UX guard, not a security control: the write scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_upload_script,
			annotations: TOOL_ANNOTATIONS.devicesdk_upload_script,
		},
		guarded(
			"devicesdk_upload_script",
			async ({
				projectId,
				deviceId,
				script,
				entrypoint,
				message,
				alerts,
				dry_run,
				confirm,
				plan_token,
			}: {
				projectId: string;
				deviceId: string;
				script: string;
				entrypoint: string;
				message?: string;
				alerts?: AlertDeclaration[];
				dry_run?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				const dryRun = dry_run === true;
				const scriptBytes = Buffer.byteLength(script, "utf8");
				const actionArgs = {
					projectId,
					deviceId,
					script,
					entrypoint,
					message: message ?? null,
					...(alerts ? { alerts } : {}),
				};
				// Local, side-effect-free validation shared by dry_run and the
				// confirmation branch. In the latter it runs BEFORE the plan_token
				// is consumed, so a bad bundle does not burn the token.
				const validateScriptLocally =
					async (): Promise<CallToolResult | null> => {
						if (scriptBytes > MAX_SCRIPT_SIZE_BYTES) {
							return errorResult(
								errorEnvelope("invalid_request", {
									message: `Script is ${scriptBytes} bytes; the limit is ${MAX_SCRIPT_SIZE_BYTES}.`,
									details: {
										script_bytes: scriptBytes,
										max_script_bytes: MAX_SCRIPT_SIZE_BYTES,
									},
								}),
							);
						}
						const validation = await validateUserScript(script, entrypoint);
						if (!validation.valid) {
							return errorResult(
								errorEnvelope("invalid_request", {
									message: `Script validation failed: ${validation.errors.join("; ")}`,
									details: {
										errors: validation.errors.map((err) => ({
											message: err,
										})),
										warnings: validation.warnings,
									},
								}),
							);
						}
						return null;
					};

				if (dryRun) {
					// Local, side-effect-free validation: the same static check the
					// upload route runs, so an invalid bundle is reported without
					// storing a version.
					const invalid = await validateScriptLocally();
					if (invalid) return invalid;
					const fetched = await fetchDeviceSnapshot(projectId, deviceId);
					const { snapshot, lookup } = fetched;
					if (lookup === "not_found") {
						return errorResult(
							errorEnvelope("not_found", {
								message: "Project or device not found.",
								details: { projectId, deviceId },
							}),
						);
					}
					const planToken = await issuePlanToken(
						"devicesdk_upload_script",
						actionArgs,
						devicePlanState(fetched),
					);
					return uploadPlan({
						projectId,
						deviceId,
						entrypoint,
						scriptBytes,
						device: snapshot,
						lookup,
						dryRun: true,
						requiresConfirmation: snapshot.connected !== false,
						planToken,
					});
				}

				const fetched = await fetchDeviceSnapshot(projectId, deviceId);
				const { snapshot, lookup } = fetched;
				// Unknown connectivity is treated as "may restart": require confirm
				// rather than restart a device the caller cannot see. The snapshot
				// is a point-in-time read: the device can connect between this
				// check and the REST call, which is why the REST route stays the
				// authority and `confirm` is only a UX guard.
				const needsConfirmation = snapshot.connected !== false;
				// `confirm` is only a gate when confirmation is actually needed
				// (connected or unknown connectivity). For an offline device it is
				// ignored: no plan_token is required and any supplied one is
				// neither checked nor consumed.
				// The token is checked before not_found so a token from another
				// device still reports the binding error.
				if (needsConfirmation && confirm === true) {
					const invalid = await validateScriptLocally();
					if (invalid) return invalid;
					const denied = await requirePlanToken(
						"devicesdk_upload_script",
						actionArgs,
						devicePlanState(fetched),
						plan_token,
					);
					if (denied) return denied;
				}
				if (lookup === "not_found") {
					return errorResult(
						errorEnvelope("not_found", {
							message: "Project or device not found.",
							details: { projectId, deviceId },
						}),
					);
				}
				if (needsConfirmation && confirm !== true) {
					const planToken = await issuePlanToken(
						"devicesdk_upload_script",
						actionArgs,
						devicePlanState(fetched),
					);
					return uploadPlan({
						projectId,
						deviceId,
						entrypoint,
						scriptBytes,
						device: snapshot,
						lookup,
						dryRun: false,
						requiresConfirmation: true,
						planToken,
					});
				}

				const notices = !needsConfirmation
					? ignoredControlNotices({
							confirm,
							planToken: plan_token,
							confirmMessage:
								"confirm: true was ignored: the device is offline, so uploading does not require confirmation.",
						})
					: [];
				return call(
					"devicesdk_upload_script",
					"PUT",
					["v1", "projects", projectId, "devices", deviceId, "script"],
					{ body: { script, entrypoint, message, alerts } },
					notices.length > 0
						? (body) => attachNotices(body, notices)
						: undefined,
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_deploy_version",
		{
			title: TOOL_ANNOTATIONS.devicesdk_deploy_version.title,
			description: scopedDescription(
				"devicesdk_deploy_version",
				"Activate a previously-uploaded script version on a device (rollback or " +
					"promote); this restarts the device with the selected version - the version " +
					"must already exist per devicesdk_list_versions. When the device is " +
					"connected, pass dry_run: true, show the user the plan (current version -> " +
					"target), then call again with confirm: true and the plan_token from that " +
					"plan; dry_run returns the plan without deploying. Deploying needs only " +
					"`write`, and `write` can run code on your " +
					"devices - grant it only to agents you trust with your scripts.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				// Version ids are server-minted UUIDs (crypto.randomUUID()).
				versionId: z
					.string()
					.regex(
						/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
					),
				dry_run: z
					.boolean()
					.optional()
					.describe(
						"Validate the version and return the deploy plan without changing anything.",
					),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required when the device is connected (deploying restarts it), with the plan_token from the plan. A UX guard, not a security control: the write scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_deploy_version,
			annotations: TOOL_ANNOTATIONS.devicesdk_deploy_version,
		},
		guarded(
			"devicesdk_deploy_version",
			async ({
				projectId,
				deviceId,
				versionId,
				dry_run,
				confirm,
				plan_token,
			}: {
				projectId: string;
				deviceId: string;
				versionId: string;
				dry_run?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				const dryRun = dry_run === true;
				const actionArgs = { projectId, deviceId, versionId };
				const fetched = await fetchDeviceSnapshot(projectId, deviceId);
				const { snapshot, lookup } = fetched;
				const fetchVersionState = async () => {
					let versionExists: boolean | null = null;
					let versionsState: Record<string, unknown> | null = null;
					if (hasScope(scopes, "read")) {
						const versions = await rest("devicesdk_list_versions", "GET", [
							"v1",
							"projects",
							projectId,
							"devices",
							deviceId,
							"script",
							"versions",
						]);
						const listed = (versions.body as { result?: unknown } | undefined)
							?.result;
						if (versions.status === 200 && Array.isArray(listed)) {
							const items = listed.map((entry) => {
								const item = entry as {
									version_id?: unknown;
									is_current?: unknown;
								};
								return {
									version_id:
										typeof item.version_id === "string"
											? item.version_id
											: null,
									is_current: item.is_current === true,
								};
							});
							versionExists = items.some(
								(entry) => entry.version_id === versionId,
							);
							versionsState = {
								status: versions.status,
								items,
							};
						} else {
							versionsState = {
								status: versions.status,
								items: null,
							};
						}
					} else {
						versionsState = { status: "forbidden", items: null };
					}
					return { versionExists, versionsState };
				};

				// Same TOCTOU note as upload_script: the connected state can change
				// between this plan and the deploy call; confirm is UX, not control.
				const needsConfirmation = snapshot.connected !== false;
				// Only a required confirmation is gated by the plan token; for an
				// offline device `confirm` is ignored and no token is consumed. The
				// token is checked before not_found so a token from another device
				// still reports the binding error.
				if (needsConfirmation && confirm === true) {
					const { versionsState } = await fetchVersionState();
					const denied = await requirePlanToken(
						"devicesdk_deploy_version",
						actionArgs,
						{
							...devicePlanState(fetched),
							versions: versionsState,
						},
						plan_token,
					);
					if (denied) return denied;
				}
				if (lookup === "not_found") {
					return errorResult(
						errorEnvelope("not_found", {
							message: "Project or device not found.",
							details: { projectId, deviceId },
						}),
					);
				}
				if (dryRun || (needsConfirmation && confirm !== true)) {
					// Check the target version when the token can read the list; a
					// token without `read` still gets a plan, flagged as unverified.
					const { versionExists, versionsState } = await fetchVersionState();
					const planToken = await issuePlanToken(
						"devicesdk_deploy_version",
						actionArgs,
						{
							...devicePlanState(fetched),
							versions: versionsState,
						},
					);
					return deployPlan({
						projectId,
						deviceId,
						versionId,
						versionExists,
						currentVersionId: snapshot.current_version_id,
						device: snapshot,
						lookup,
						dryRun,
						requiresConfirmation: needsConfirmation && confirm !== true,
						planToken,
					});
				}

				const notices = !needsConfirmation
					? ignoredControlNotices({
							confirm,
							planToken: plan_token,
							confirmMessage:
								"confirm: true was ignored: the device is offline, so deploying does not require confirmation.",
						})
					: [];
				return call(
					"devicesdk_deploy_version",
					"POST",
					[
						"v1",
						"projects",
						projectId,
						"devices",
						deviceId,
						"script",
						"versions",
						versionId,
						"deploy",
					],
					undefined,
					notices.length > 0
						? (body) => attachNotices(body, notices)
						: undefined,
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_deploy_batch",
		{
			title: TOOL_ANNOTATIONS.devicesdk_deploy_batch.title,
			description: scopedDescription(
				"devicesdk_deploy_batch",
				"Upload and deploy a script to many devices in one request (per-device result: " +
					"success, partial or failed). Device slugs that do not exist yet are created. " +
					"Every device gets its own version and each connected device restarts, so this " +
					"always needs confirm: true together with the plan_token from dry_run; `dry_run` " +
					"validates the scripts and returns the plan (target device list, restart " +
					"effects) without storing or deploying anything.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				devices: z
					.record(
						z.string().regex(slugRegex),
						z.object({
							script: z
								.string()
								.min(1)
								.describe("JavaScript or TypeScript source."),
							entrypoint: z
								.string()
								.min(1)
								.max(255)
								.regex(
									JS_IDENTIFIER_REGEX,
									"Entrypoint must be a valid JavaScript identifier",
								),
							alerts: versionAlertsSchema,
						}),
					)
					.refine(
						(devices) => Object.keys(devices).length <= MAX_BATCH_DEVICES,
						{
							message: `devices is limited to ${MAX_BATCH_DEVICES} per call`,
						},
					)
					.describe("Map of device slug to {script, entrypoint, alerts}."),
				message: z
					.string()
					.max(500)
					.optional()
					.describe("Optional version note applied to every version."),
				dry_run: z.boolean().optional(),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required: connected devices restart. Must be paired with the plan_token from dry_run. A UX guard; the write scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_deploy_batch,
			annotations: TOOL_ANNOTATIONS.devicesdk_deploy_batch,
		},
		guarded(
			"devicesdk_deploy_batch",
			async ({
				projectId,
				devices,
				message,
				dry_run,
				confirm,
				plan_token,
			}: {
				projectId: string;
				devices: Record<
					string,
					{ script: string; entrypoint: string; alerts?: AlertDeclaration[] }
				>;
				message?: string;
				dry_run?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				const dryRun = dry_run === true;
				const deviceIds = Object.keys(devices);
				if (deviceIds.length === 0) {
					return errorResult(
						errorEnvelope("invalid_request", {
							message: "`devices` must contain at least one device.",
						}),
					);
				}
				const actionArgs = { projectId, devices, message: message ?? null };
				const batchState = async (ids: string[]) => {
					const entries = await Promise.all(
						ids.map(async (id) => {
							const fetched = await fetchDeviceSnapshot(projectId, id);
							return [id, devicePlanState(fetched)] as const;
						}),
					);
					return { devices: Object.fromEntries(entries) };
				};

				// Aggregate size gate before any per-script parsing: a batch of
				// 100 large bundles must not be validated (or buffered) first.
				const totalBytes = Object.values(devices).reduce(
					(sum, entry) => sum + Buffer.byteLength(entry.script, "utf8"),
					0,
				);
				if (totalBytes > MAX_BATCH_SCRIPT_BYTES) {
					return errorResult(
						errorEnvelope("invalid_request", {
							message: `Batch scripts total ${totalBytes} bytes; the limit is ${MAX_BATCH_SCRIPT_BYTES}.`,
							details: {
								total_bytes: totalBytes,
								max_total_bytes: MAX_BATCH_SCRIPT_BYTES,
							},
						}),
					);
				}

				// Validate exactly what the REST route would enforce before either
				// planning or consuming a plan_token (size, syntax, entrypoint
				// export); a bad batch never burns a token.
				const problems: { device_id: string; errors: string[] }[] = [];
				for (const [deviceId, entry] of Object.entries(devices)) {
					const bytes = Buffer.byteLength(entry.script, "utf8");
					if (bytes > MAX_SCRIPT_SIZE_BYTES) {
						problems.push({
							device_id: deviceId,
							errors: [
								`script is ${bytes} bytes; the limit is ${MAX_SCRIPT_SIZE_BYTES}`,
							],
						});
						continue;
					}
					const validation = await validateUserScript(
						entry.script,
						entry.entrypoint,
					);
					if (!validation.valid) {
						problems.push({
							device_id: deviceId,
							errors: validation.errors,
						});
					}
				}
				if (problems.length > 0) {
					return errorResult(
						errorEnvelope("invalid_request", {
							message: `Script validation failed for ${problems.length} device(s).`,
							details: { errors: problems.slice(0, 5) },
						}),
					);
				}

				if (dryRun || confirm !== true) {
					const planToken = await issuePlanToken(
						"devicesdk_deploy_batch",
						actionArgs,
						await batchState(deviceIds),
					);
					return confirmationPlan({
						tool: "devicesdk_deploy_batch",
						plan: {
							projectId,
							devices: deviceIds,
							device_count: deviceIds.length,
							effects: [
								"Creates one script version per device and deploys it.",
								"Every device that is connected restarts to load its new version; an offline device picks it up on its next restart.",
								"A partial failure does not roll back the devices that succeeded.",
							],
						},
						validation: {
							device_count: deviceIds.length,
							scripts_valid: true,
						},
						dryRun,
						requiresConfirmation: confirm !== true,
						planToken,
						howToConfirm:
							"Show this plan to the user, then call devicesdk_deploy_batch again with confirm: true and the plan_token from this plan (and dry_run omitted) to deploy.",
					});
				}

				const denied = await requirePlanToken(
					"devicesdk_deploy_batch",
					actionArgs,
					await batchState(deviceIds),
					plan_token,
				);
				if (denied) return denied;

				return call(
					"devicesdk_deploy_batch",
					"PUT",
					["v1", "projects", projectId, "scripts"],
					{ body: { devices, message } },
				);
			},
		),
	);
}
