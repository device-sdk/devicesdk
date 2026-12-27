import { contentJson } from "chanfana";
import { z } from "zod";
import { BaseRoute } from "../../foundation/baseRoute";
import {
	JS_IDENTIFIER_REGEX,
	MAX_SCRIPT_SIZE_BYTES,
	RESOURCE_LIMITS,
} from "../../foundation/consts";
import { triggerDeviceReboot } from "../../foundation/deviceReboot";
import { enforceResourceLimit } from "../../foundation/limits";
import { logger } from "../../foundation/logger";
import { resolveProject } from "../../foundation/projectDeviceResolve";
import { pruneOldVersions } from "../../foundation/scriptPruning";
import { validateUserScript } from "../../foundation/scriptValidator";
import type { AppContext, tableDeviceScripts, tableDevices } from "../../types";
import { versionAlertsSchema } from "../devices/alertRules";

const deviceSlugRegex = /^[a-z][a-z0-9-]{0,31}$/;

export class BatchUploadScripts extends BaseRoute {
	public schema = {
		tags: ["Scripts"],
		summary: "Upload scripts for multiple devices at once",
		operationId: "scripts-batch-upload",
		request: {
			params: z.object({
				projectId: z.string().min(1).max(36),
			}),
			body: contentJson(
				z.object({
					devices: z
						.record(
							z.string(),
							z.object({
								script: z.string().max(MAX_SCRIPT_SIZE_BYTES),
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
						.refine((devices) => Object.keys(devices).length > 0, {
							message: "devices must contain at least one device",
						}),
					message: z.string().max(500).optional(),
				}),
			),
		},
		responses: {
			"201": {
				description:
					"Returns the created script versions. result.status is 'success' when every device deployed and 'partial' when some devices failed (per-device status/error entries name the failures). A total failure responds 500 with success:false and result.status 'failed', so clients that only check the HTTP status treat it as an error.",
				...contentJson(
					z.object({
						success: z.boolean(),
						result: z.object({
							// "success" only when all devices deployed;
							// "partial" when some failed but others succeeded;
							// "failed" when every device failed (total failure
							// is distinguishable from partial without scanning
							// the versions array).
							status: z.enum(["success", "partial", "failed"]),
							versions: z.array(
								z.object({
									device_id: z.string(),
									version_id: z.string(),
									status: z.enum(["success", "created", "error"]),
									error: z.string().optional(),
									alerts: z
										.number()
										.optional()
										.describe("How many alerts the version has."),
									device_rebooted: z.boolean(),
									reboot_reason: z.string(),
								}),
							),
							message: z.string().nullable(),
						}),
					}),
				),
			},
			"400": {
				description: "Bad request - validation failed",
			},
			"404": {
				description: "Project not found",
			},
			"500": {
				description:
					"Every device failed to deploy. The response has success:false, a top-level error and result.status 'failed' with per-device entries.",
				...contentJson(
					z.object({
						success: z.boolean(),
						error: z.string(),
						result: z.object({
							status: z.literal("failed"),
							versions: z.array(
								z.object({
									device_id: z.string(),
									version_id: z.string(),
									status: z.literal("error"),
									error: z.string().optional(),
									device_rebooted: z.boolean(),
									reboot_reason: z.string(),
								}),
							),
							message: z.string().nullable(),
						}),
					}),
				),
			},
		},
	};

	public async handle(c: AppContext) {
		const qb = c.get("qb");
		const data = await this.getValidatedData<typeof this.schema>();
		const { projectId } = data.params;

		const devicesData = data.body.devices;
		const message = data.body.message || null;

		// Validate device IDs format
		const deviceIds = Object.keys(devicesData);
		for (const deviceId of deviceIds) {
			if (!deviceSlugRegex.test(deviceId)) {
				return c.json(
					{
						success: false,
						error: `Invalid device_id format: ${deviceId}. Must be lowercase alphanumeric with hyphens, starting with a letter.`,
					},
					400,
				);
			}
		}

		// Validate all scripts first before making any changes
		const validationResults: {
			deviceId: string;
			errors: string[];
			warnings: string[];
		}[] = [];
		for (const [deviceId, data] of Object.entries(devicesData)) {
			let validation: Awaited<ReturnType<typeof validateUserScript>>;
			try {
				validation = await validateUserScript(data.script, data.entrypoint);
			} catch (err) {
				logger.error(err as Error, "Unhandled error");
				return c.json(
					{
						success: false,
						error: "Script validation service unavailable",
					},
					503,
				);
			}
			if (!validation.valid) {
				validationResults.push({
					deviceId,
					errors: validation.errors,
					warnings: validation.warnings,
				});
			}
		}

		if (validationResults.length > 0) {
			return c.json(
				{
					success: false,
					// `error` is the canonical contract field the CLI surfaces to
					// users; `errors` keeps the structured per-device detail.
					error: `Script validation failed for ${validationResults.length} device(s): ${validationResults
						.map((v) => `${v.deviceId} - ${v.errors.join("; ")}`)
						.join(" | ")}`,
					errors: validationResults.map((v) => ({
						device_id: v.deviceId,
						messages: v.errors,
					})),
				},
				400,
			);
		}

		const project = await resolveProject(c, projectId);
		if (project instanceof Response) return project;

		// Get existing devices for this project
		const existingDevicesResult = await qb
			.fetchAll<tableDevices>({
				tableName: "devices",
				where: {
					conditions: ["project_id = ?1"],
					params: [project.id],
				},
			})
			.execute();
		const existingDevices = existingDevicesResult.results || [];

		const existingDeviceMap = new Map<string, tableDevices>(
			existingDevices.map((d) => [d.device_slug, d]),
		);

		// Enforce device count limit - check how many new devices would be created
		const newDeviceCount = deviceIds.filter(
			(id) => !existingDeviceMap.has(id),
		).length;
		if (newDeviceCount > 0) {
			const limitResponse = enforceResourceLimit(
				c,
				existingDevices.length + newDeviceCount,
				RESOURCE_LIMITS.maxDevicesPerProject,
				"devices",
			);
			if (limitResponse) return limitResponse;
		}

		const r2 = c.env.SCRIPTS;
		const now = Date.now();
		const results: {
			device_id: string;
			version_id: string;
			status: "success" | "created" | "error";
			error?: string;
			alerts?: number;
			device_rebooted: boolean;
			reboot_reason: string;
		}[] = [];

		// Process each device. Each device's create+upload+deploy is isolated
		// in its own try/catch so one failing device (blob write, insert, prune)
		// never aborts the batch after earlier devices were already deployed -
		// failures are reported per-device instead of as a bare 500.
		for (const [deviceSlug, data] of Object.entries(devicesData)) {
			const result: (typeof results)[number] = {
				device_id: deviceSlug,
				version_id: "",
				status: "error",
				device_rebooted: false,
				reboot_reason: "",
			};
			try {
				let device = existingDeviceMap.get(deviceSlug);
				let status: "success" | "created" = "success";

				// Auto-create device if it doesn't exist
				if (!device) {
					const newDevice = await qb
						.insert<tableDevices>({
							tableName: "devices",
							data: {
								id: crypto.randomUUID(),
								project_id: project.id,
								device_slug: deviceSlug,
								name: null,
								description: null,
								created_at: now,
								updated_at: now,
							},
							returning: "*",
						})
						.execute();

					if (!newDevice.results) {
						throw new Error("failed to create device");
					}
					device = newDevice.results;
					status = "created";
				}

				const versionId = crypto.randomUUID();

				// Store the script in the blob store using slug-based paths to
				// match the reading endpoints (getScript, getVersion,
				// deployVersion) which use URL slugs.
				// /{userId}/{projectSlug}/{deviceSlug}/{versionId}.js
				try {
					await r2.put(
						`${project.user_id}/${projectId}/${deviceSlug}/${versionId}.js`,
						data.script,
					);
					// Write latest.js so getScript can return the currently
					// deployed script.
					await r2.put(
						`${project.user_id}/${projectId}/${deviceSlug}/latest.js`,
						data.script,
					);
				} catch (err) {
					logger.error(err as Error, "Unhandled error");
					throw new Error(`Failed to store script for device ${deviceSlug}`);
				}

				// Prune oldest non-current versions if at the limit (FIFO).
				// Runs after the blob is stored but before the insert -
				// pruneOldVersions counts against the pre-insert rows and
				// makes room for the incoming one, and a failed blob write
				// can never cost an existing version.
				await pruneOldVersions(
					c.env.DB,
					c.env.SCRIPTS,
					device,
					project.user_id,
					projectId,
					deviceSlug,
					RESOURCE_LIMITS.maxScriptVersionsPerDevice,
				);

				const alerts = data.alerts
					? JSON.stringify(data.alerts)
					: c.env.alerts.rules.versionAlerts(device.current_version_id);

				// Create the script version record
				await qb
					.insert<tableDeviceScripts>({
						tableName: "device_scripts",
						data: {
							id: versionId,
							device_id: device.id,
							version_id: versionId,
							entrypoint: data.entrypoint,
							message: message,
							created_at: now,
							alerts,
						},
					})
					.execute();

				// Update the device's current_version_id
				await qb
					.update({
						tableName: "devices",
						data: {
							current_version_id: versionId,
							updated_at: now,
						},
						where: {
							conditions: ["id = ?1"],
							params: [device.id],
						},
					})
					.execute();

				if (data.alerts) {
					c.env.alerts.rules.applyVersion(device.id, versionId);
				}

				// New script: the previous load/handler error is stale (F3.6).
				c.env.DEVICE.get(project.id, device.id).scriptDeployed();

				// Trigger device reboot so it loads the new script
				const rebootResult = await triggerDeviceReboot(
					c.env,
					project.id,
					device.id,
				);

				result.version_id = versionId;
				result.status = status;
				result.alerts = (JSON.parse(alerts) as unknown[]).length;
				result.device_rebooted = rebootResult.rebooted;
				result.reboot_reason = rebootResult.reason;
			} catch (err) {
				// Log the internal detail; never return raw error text
				// (paths, SQL, blob keys) to the API client.
				logger.error(err as Error, "Batch upload device failed", {
					deviceId: deviceSlug,
				});
				result.error = "Device deployment failed";
			}
			results.push(result);
		}

		const failedCount = results.filter((r) => r.status === "error").length;
		if (failedCount === results.length) {
			// Total failure: a non-2xx response so clients that only look at
			// the HTTP status (older CLIs) cannot report success. Partial
			// failures stay 201 with per-device entries, handled by clients
			// that understand result.status.
			return c.json(
				{
					success: false,
					error: "All devices failed to deploy",
					result: {
						status: "failed",
						versions: results,
						message: message,
					},
				},
				500,
			);
		}
		const status = failedCount === 0 ? "success" : "partial";
		return c.json(
			{
				success: true,
				result: {
					status,
					versions: results,
					message: message,
				},
			},
			201,
		);
	}
}
