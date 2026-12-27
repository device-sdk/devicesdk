import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmationPlan } from "./actionPlans";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import { errorEnvelope, errorResult } from "./errors";
import { compactOtaAttemptState, compactOtaReleaseState } from "./planState";
import {
	deviceIdParam,
	planTokenParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

/**
 * Credential lifecycle (catalogue #24). Admin-only and destructive: rotating
 * the device token revokes the previous one and closes the live WebSocket, so
 * the device must be reflashed. The new token is returned exactly once.
 */
export function registerAdminTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const {
		call,
		rest,
		guarded,
		fetchDeviceSnapshot,
		issuePlanToken,
		requirePlanToken,
	} = helpers;

	server.registerTool(
		"devicesdk_backup_create",
		{
			title: TOOL_ANNOTATIONS.devicesdk_backup_create.title,
			description: scopedDescription(
				"devicesdk_backup_create",
				"Create a full server backup: a single archive under the server's DATA_DIR/backups " +
					"containing a consistent SQLite snapshot, every deployed script and the server's " +
					"token HMAC secret. The archive stays ON THE SERVER (mode 0600) and is downloaded " +
					"by the operator with `devicesdk backup download`; this tool never returns its " +
					"contents and takes no passphrase (secrets must not transit an agent). Encrypted " +
					"archives are created with `devicesdk backup create --passphrase-file` or the REST " +
					"route. Only the owner of the server (its oldest account) can use the backup tools. Restoring is offline-only (`bun run restore`) and deliberately has no " +
					"tool. Needs `admin` and `confirm: true` with the plan_token from dry_run; " +
					"`dry_run` or a missing confirm returns a plan with plan_token. One backup runs at a time (409 `backup_in_progress`).",
			),
			inputSchema: z.object({
				note: z
					.string()
					.max(500)
					.optional()
					.describe("Free-form label stored in the manifest (no secrets)."),
				dry_run: z
					.boolean()
					.optional()
					.describe("Return the plan instead of running."),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required: a backup writes a secret-bearing archive on the server. Pair with the plan_token from dry_run. A UX guard; admin is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_backup_create,
			annotations: TOOL_ANNOTATIONS.devicesdk_backup_create,
		},
		guarded(
			"devicesdk_backup_create",
			async ({
				note,
				dry_run,
				confirm,
				plan_token,
			}: {
				note?: string;
				dry_run?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				const actionArgs = { note: note ?? null };
				// Creating an archive does not depend on the existing backup list:
				// a newly appearing archive must not invalidate this plan (concurrent
				// runs are refused by the route with backup_in_progress). A future
				// restore/delete tool would bind to that archive's id/sha256 instead.
				const backupPlanState = { operation: "backup_create" };
				if (dry_run === true || confirm !== true) {
					const planToken = await issuePlanToken(
						"devicesdk_backup_create",
						actionArgs,
						backupPlanState,
					);
					return confirmationPlan({
						tool: "devicesdk_backup_create",
						plan: {
							note: note ?? null,
							encrypted: false,
							effects: [
								"Writes one archive under DATA_DIR/backups with a VACUUM INTO database snapshot, every deployed script and the token HMAC secret.",
								"The archive stays on the server; download it with `devicesdk backup download <id>` and keep it at mode 0600.",
								"Old archives beyond BACKUP_KEEP are pruned after a successful backup.",
							],
						},
						validation: {
							running: null,
						},
						dryRun: dry_run === true,
						planToken,
						howToConfirm:
							"Show this plan to the user, then call devicesdk_backup_create again with confirm: true and the plan_token from this plan (and dry_run omitted or false).",
					});
				}
				const tokenDenied = await requirePlanToken(
					"devicesdk_backup_create",
					actionArgs,
					backupPlanState,
					plan_token,
				);
				if (tokenDenied) return tokenDenied;

				return call(
					"devicesdk_backup_create",
					"POST",
					["v1", "admin", "backup"],
					{ body: note ? { note } : {} },
					(body) => ({
						...body,
						result: {
							...(body.result as Record<string, unknown>),
							next_step:
								"The archive is on the server. Download it with `devicesdk backup download <id>` (REST GET /v1/admin/backups/<id>) and copy it off-site; it contains secrets.",
						},
					}),
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_backup_list",
		{
			title: TOOL_ANNOTATIONS.devicesdk_backup_list.title,
			description: scopedDescription(
				"devicesdk_backup_list",
				"List the backup archives stored on this server (newest first) with their id, size, " +
					"SHA-256, age, schema version and row counts. Reads only sidecar metadata, so it " +
					"works for encrypted archives too. Needs `admin` and the owner of the server; the archive contents are never " +
					"returned.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_backup_list,
			annotations: TOOL_ANNOTATIONS.devicesdk_backup_list,
		},
		guarded("devicesdk_backup_list", async () =>
			call("devicesdk_backup_list", "GET", ["v1", "admin", "backups"]),
		),
	);

	server.registerTool(
		"devicesdk_backup_run",
		{
			title: TOOL_ANNOTATIONS.devicesdk_backup_run.title,
			description: scopedDescription(
				"devicesdk_backup_run",
				"Run the server's daily backup now: one encrypted archive in DATA_DIR/backups, plus the " +
					"copies to a folder or S3 that the operator configured (BACKUP_COPY_DIR, BACKUP_S3_*). " +
					"Use it before a risky change, or to test the copies. It replaces the daily backup of the " +
					"same day and never touches older days. `daily.error` and `daily.copies[].error` say what " +
					"failed; `daily.running: true` means that it still runs, so read " +
					"devicesdk_backup_list later. Needs `admin` and the owner of the server.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_backup_run,
			annotations: TOOL_ANNOTATIONS.devicesdk_backup_run,
		},
		guarded("devicesdk_backup_run", async () =>
			call("devicesdk_backup_run", "POST", ["v1", "admin", "backup", "daily"]),
		),
	);

	server.registerTool(
		"devicesdk_device_token_rotate",
		{
			title: TOOL_ANNOTATIONS.devicesdk_device_token_rotate.title,
			description: scopedDescription(
				"devicesdk_device_token_rotate",
				"Rotate a device's firmware credential. The previous token is revoked and the " +
					"live device WebSocket closes immediately; the device stays offline until it is " +
					"reflashed with an image carrying the new credential. The new secret is returned " +
					"exactly once, in structuredContent AND in the text result (`token`), alongside " +
					"`last_four`; an agent must not repeat the token to the user beyond `last_four`, " +
					"must store it only in the firmware image, and must never log it. Needs `admin` " +
					"and `confirm: true` with the plan_token from the plan; without confirm it " +
					"returns a plan with plan_token instead of rotating. " +
					"Budgeted on its own low `admin` rate-limit bucket.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required: rotation disconnects the device until it is reflashed. Pair with the plan_token from the plan. A UX guard; admin is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_device_token_rotate,
			annotations: TOOL_ANNOTATIONS.devicesdk_device_token_rotate,
		},
		guarded(
			"devicesdk_device_token_rotate",
			async ({
				projectId,
				deviceId,
				confirm,
				plan_token,
			}: {
				projectId: string;
				deviceId: string;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				// Never plan for a device that does not exist (the token has admin,
				// so it can always read; a missing device is a real 404).
				const fetched = await fetchDeviceSnapshot(projectId, deviceId);
				const { snapshot, lookup } = fetched;
				const actionArgs = { projectId, deviceId };
				const state = { device: snapshot, lookup };
				if (confirm === true) {
					const tokenDenied = await requirePlanToken(
						"devicesdk_device_token_rotate",
						actionArgs,
						state,
						plan_token,
					);
					if (tokenDenied) return tokenDenied;
				}
				if (lookup === "not_found") {
					return errorResult(
						errorEnvelope("not_found", {
							message: "Project or device not found.",
							details: { projectId, deviceId },
						}),
					);
				}
				if (confirm !== true) {
					const planToken = await issuePlanToken(
						"devicesdk_device_token_rotate",
						actionArgs,
						state,
					);
					return confirmationPlan({
						tool: "devicesdk_device_token_rotate",
						plan: {
							projectId,
							deviceId,
							effects: [
								"Revokes the current device token and closes the live WebSocket: the device goes offline until it is reflashed with an image carrying the new credential.",
								"The new token is shown once in the result; store it only in the firmware image and never repeat it beyond last_four.",
							],
						},
						validation: {
							exists: lookup === "ok" ? true : null,
							existence_check:
								lookup === "ok"
									? "verified"
									: "not verified (token has no read scope)",
						},
						planToken,
						howToConfirm:
							"Show this plan to the user, then call devicesdk_device_token_rotate again with confirm: true and the plan_token from this plan. Download/flash the device firmware afterwards.",
					});
				}

				return call(
					"devicesdk_device_token_rotate",
					"POST",
					["v1", "projects", projectId, "devices", deviceId, "token"],
					undefined,
					(body) => ({
						...body,
						result: {
							...(body.result as Record<string, unknown>),
							// Makes the one-time nature explicit to the agent.
							token_shown_once: true,
							next_step:
								"Reflash the device with its firmware image (devicesdk flash <device>) to install this credential; the old one no longer connects.",
						},
					}),
				);
			},
		),
	);
	server.registerTool(
		"devicesdk_ota_keys",
		{
			title: TOOL_ANNOTATIONS.devicesdk_ota_keys.title,
			description: scopedDescription(
				"devicesdk_ota_keys",
				"List the active and standby OTA signing public keys and the current trust_seq. Private keys are never returned.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_ota_keys,
			annotations: TOOL_ANNOTATIONS.devicesdk_ota_keys,
		},
		guarded("devicesdk_ota_keys", async () =>
			call("devicesdk_ota_keys", "GET", ["v1", "admin", "ota", "keys"]),
		),
	);

	server.registerTool(
		"devicesdk_ota_releases",
		{
			title: TOOL_ANNOTATIONS.devicesdk_ota_releases.title,
			description: scopedDescription(
				"devicesdk_ota_releases",
				"List signed OTA manifests (target, build, sha256, key_id, signature).",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_ota_releases,
			annotations: TOOL_ANNOTATIONS.devicesdk_ota_releases,
		},
		guarded("devicesdk_ota_releases", async () =>
			call("devicesdk_ota_releases", "GET", ["v1", "admin", "ota", "releases"]),
		),
	);

	server.registerTool(
		"devicesdk_ota_trust",
		{
			title: TOOL_ANNOTATIONS.devicesdk_ota_trust.title,
			description: scopedDescription(
				"devicesdk_ota_trust",
				"List the signed trust_update history (exact doc bytes and DER signature).",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_ota_trust,
			annotations: TOOL_ANNOTATIONS.devicesdk_ota_trust,
		},
		guarded("devicesdk_ota_trust", async () =>
			call("devicesdk_ota_trust", "GET", ["v1", "admin", "ota", "trust"]),
		),
	);

	server.registerTool(
		"devicesdk_ota_sign",
		{
			title: TOOL_ANNOTATIONS.devicesdk_ota_sign.title,
			description: scopedDescription(
				"devicesdk_ota_sign",
				"Sign a cached app image after verifying its sha256/size and GitHub build attestation. Needs admin and confirm:true with the plan_token from dry_run; dry_run/missing confirm returns a plan with plan_token. Uses the server's active ECDSA key; the private key is never exposed.",
			),
			inputSchema: z.object({
				target: z.string(),
				build: z.number().int().positive(),
				min_build: z.number().int().nonnegative().optional(),
				sha256: z.string().regex(/^[a-f0-9]{64}$/),
				size: z.number().int().positive(),
				version: z.string().optional(),
				dry_run: z.boolean().optional(),
				confirm: z.boolean().optional(),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_ota_sign,
			annotations: TOOL_ANNOTATIONS.devicesdk_ota_sign,
		},
		guarded("devicesdk_ota_sign", async (args) => {
			const actionArgs = {
				target: args.target,
				build: args.build,
				min_build: args.min_build ?? null,
				sha256: args.sha256,
				size: args.size,
				version: args.version ?? null,
			};
			const otaSignState = async () => {
				const listed = await rest("devicesdk_ota_releases", "GET", [
					"v1",
					"admin",
					"ota",
					"releases",
				]);
				const result =
					listed.status === 200
						? ((listed.body as { result?: unknown } | undefined)?.result ??
							null)
						: null;
				return {
					status: listed.status,
					relevant: compactOtaReleaseState(result, args.target, args.build),
				};
			};
			if (args.dry_run === true || args.confirm !== true) {
				const planToken = await issuePlanToken(
					"devicesdk_ota_sign",
					actionArgs,
					await otaSignState(),
				);
				return confirmationPlan({
					tool: "devicesdk_ota_sign",
					plan: actionArgs,
					validation: { artifact: "not checked in dry-run" },
					planToken,
					dryRun: args.dry_run === true,
					howToConfirm:
						"Show this plan to the user, then call devicesdk_ota_sign again with confirm: true and the plan_token from this plan.",
				});
			}
			const tokenDenied = await requirePlanToken(
				"devicesdk_ota_sign",
				actionArgs,
				await otaSignState(),
				args.plan_token,
			);
			if (tokenDenied) return tokenDenied;
			const body = {
				target: args.target,
				build: args.build,
				...(args.min_build !== undefined ? { min_build: args.min_build } : {}),
				sha256: args.sha256,
				size: args.size,
				...(args.version !== undefined ? { version: args.version } : {}),
			};
			return call(
				"devicesdk_ota_sign",
				"POST",
				["v1", "admin", "ota", "sign"],
				{ body },
			);
		}),
	);

	server.registerTool(
		"devicesdk_device_ota",
		{
			title: TOOL_ANNOTATIONS.devicesdk_device_ota.title,
			description: scopedDescription(
				"devicesdk_device_ota",
				"Send a signed OTA offer to one connected device: it downloads the image over HTTPS with its pinned CA, verifies signature/SHA-256/build and reboots. Needs hardware and confirm:true with the plan_token from dry_run; an explicit build needs admin. Track it with devicesdk_device_ota_status.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				build: z.number().int().positive().optional(),
				dry_run: z.boolean().optional(),
				confirm: z.boolean().optional(),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_device_ota,
			annotations: TOOL_ANNOTATIONS.devicesdk_device_ota,
		},
		guarded("devicesdk_device_ota", async (args) => {
			const actionArgs = {
				projectId: args.projectId,
				deviceId: args.deviceId,
				build: args.build ?? null,
			};
			const deviceOtaState = async () => {
				const fetched = await fetchDeviceSnapshot(
					args.projectId,
					args.deviceId,
				);
				const status = await rest("devicesdk_device_ota_status", "GET", [
					"v1",
					"projects",
					args.projectId,
					"devices",
					args.deviceId,
					"ota",
				]);
				const statusResult =
					status.status === 200
						? ((status.body as { result?: unknown } | undefined)?.result ??
							null)
						: null;
				return {
					device: fetched.snapshot,
					lookup: fetched.lookup,
					ota_attempt: {
						http_status: status.status,
						...compactOtaAttemptState(statusResult),
					},
				};
			};
			if (args.dry_run === true || args.confirm !== true) {
				const planToken = await issuePlanToken(
					"devicesdk_device_ota",
					actionArgs,
					await deviceOtaState(),
				);
				return confirmationPlan({
					tool: "devicesdk_device_ota",
					plan: actionArgs,
					validation: { sent: false },
					planToken,
					dryRun: args.dry_run === true,
					howToConfirm:
						"Show this plan to the user, then call devicesdk_device_ota again with confirm: true and the plan_token from this plan to send the signed OTA offer; the device will download, verify and reboot.",
				});
			}
			const tokenDenied = await requirePlanToken(
				"devicesdk_device_ota",
				actionArgs,
				await deviceOtaState(),
				args.plan_token,
			);
			if (tokenDenied) return tokenDenied;
			return call(
				"devicesdk_device_ota",
				"POST",
				["v1", "projects", args.projectId, "devices", args.deviceId, "ota"],
				{
					body: {
						confirm: true,
						...(args.build !== undefined ? { build: args.build } : {}),
					},
				},
			);
		}),
	);
	server.registerTool(
		"devicesdk_tls_status",
		{
			title: TOOL_ANNOTATIONS.devicesdk_tls_status.title,
			description: scopedDescription(
				"devicesdk_tls_status",
				"Show the server CA fingerprint, leaf validity, SANs and pinned-CA mode. Private keys are never returned.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_tls_status,
			annotations: TOOL_ANNOTATIONS.devicesdk_tls_status,
		},
		guarded("devicesdk_tls_status", async () =>
			call("devicesdk_tls_status", "GET", ["v1", "admin", "tls"]),
		),
	);
	server.registerTool(
		"devicesdk_device_ota_status",
		{
			title: TOOL_ANNOTATIONS.devicesdk_device_ota_status.title,
			description: scopedDescription(
				"devicesdk_device_ota_status",
				"Return the latest OTA attempt for one device (build, status, bytes served, result code).",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_device_ota_status,
			annotations: TOOL_ANNOTATIONS.devicesdk_device_ota_status,
		},
		guarded("devicesdk_device_ota_status", async ({ projectId, deviceId }) =>
			call("devicesdk_device_ota_status", "GET", [
				"v1",
				"projects",
				projectId,
				"devices",
				deviceId,
				"ota",
			]),
		),
	);
}
