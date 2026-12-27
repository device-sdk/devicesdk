import fs from "node:fs/promises";
import path from "node:path";
import { type AlertDeclaration, MAX_SCRIPT_SIZE_BYTES } from "@devicesdk/core";
import {
	createDevice,
	createProject,
	DeviceSDKApiError,
	getDeviceStatus,
	getProject,
	uploadScript,
	uploadScriptsBatch,
	upsertDeviceEntities,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import {
	formatTypecheckDiagnostics,
	runProjectTypecheck,
} from "../typecheck.js";
import { getConfigDir, loadConfig } from "../utils.js";
import { buildDevice, formatSize, generateDeviceTypes } from "./build.js";

interface DeployOptions {
	device?: string;
	message?: string;
	dryRun?: boolean;
	config?: string;
	json?: boolean;
	skipTypecheck?: boolean;
}

const DEPLOY_DOCS = "https://docs.devicesdk.com/cli/deploy/";

async function ensureProjectExists(
	token: string,
	projectId: string,
	json: boolean,
): Promise<void> {
	try {
		await getProject(token, projectId);
	} catch (error) {
		if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
			if (!json) console.log(`\nProject "${projectId}" not found. Creating...`);
			try {
				await createProject(token, projectId);
				if (!json) console.log(`✓ Created project "${projectId}"`);
				return;
			} catch (createError) {
				if (createError instanceof DeviceSDKApiError && !json) {
					console.error(
						`\n✗ Failed to create project "${projectId}": ${createError.message}`,
					);
					if (createError.hint) console.error(`  ${createError.hint}`);
					if (createError.responseBody) {
						console.error(JSON.stringify(createError.responseBody, null, 2));
					}
				}
				throw createError;
			}
		}
		throw error;
	}
}

interface JsonDeployVersion {
	deviceId: string;
	versionId: string;
	status: "created" | "updated";
	deviceRebooted: boolean;
	rebootReason: string;
	alerts?: number;
}

const alertCount = (count: number) => `${count} alert${count === 1 ? "" : "s"}`;

/** A server that does not know the alerts of the config ignores them. */
function warnAboutAlerts(
	deviceId: string,
	declared: number,
	applied: number | undefined,
): void {
	if (declared === 0 || applied !== undefined) return;
	console.error(
		`⚠ ${deviceId}: the server is too old for the alerts of devicesdk.ts and ignored them. Update it and deploy again.`,
	);
}

export default async function deploy(
	options: DeployOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	// Batch deploys can partially fail: remember which devices failed so the
	// entity upload above still runs for the ones that succeeded, and the
	// published versions are reported before exiting non-zero.
	let partialFailure: { failed: string[]; total: number } | null = null;
	try {
		const token = await requireAuth();
		const config = await loadConfig(options.config);
		const configDir = getConfigDir(options.config);
		const buildDir = path.join(configDir, ".devicesdk", "build");

		// Generate the RPC types before typechecking so a fresh checkout does
		// not fail on a missing devicesdk-env.d.ts.
		await generateDeviceTypes(config, configDir, { silent: json });

		// Typecheck before bundling/uploading: the server only parses the
		// bundle, so a type error would deploy a script that fails at runtime.
		const typecheck = await runProjectTypecheck({
			configDir,
			skip: options.skipTypecheck,
		});
		if (typecheck.errorCount > 0) {
			const count = typecheck.errorCount;
			const msg = `Typecheck failed with ${count} error${count === 1 ? "" : "s"} - nothing was uploaded`;
			const hint =
				"Fix the reported type errors, or pass --skip-typecheck to deploy anyway.";
			if (json) {
				emitJsonError(msg, {
					code: "typecheck_failed",
					hint,
					docs: DEPLOY_DOCS,
					details: { diagnostics: typecheck.diagnostics },
				});
			} else {
				console.error(`✗ ${msg}\n`);
				for (const line of formatTypecheckDiagnostics(typecheck.diagnostics)) {
					console.error(`  ${line}`);
				}
				console.error(`\n  ${hint}`);
			}
			process.exit(EXIT.BUILD_ERROR);
			return;
		}
		if (
			typecheck.skipped &&
			typecheck.reason === "typescript_not_installed" &&
			!json
		) {
			console.warn(
				"⚠ Typecheck skipped: no `typescript` in this project (add it as a devDependency, or pass --skip-typecheck).",
			);
		}

		// Create build directory
		await fs.mkdir(buildDir, { recursive: true });

		// Filter devices if specific device requested
		let devicesToDeploy = Object.entries(config.devices);
		if (options.device) {
			const device = config.devices[options.device];
			if (!device) {
				const msg = `Device "${options.device}" not found in config. Available: ${Object.keys(config.devices).join(", ")}`;
				if (json)
					emitJsonError(msg, {
						code: "device_not_in_config",
						hint: "Check the device key in devicesdk.ts, or omit --device to deploy every device.",
						docs: DEPLOY_DOCS,
					});
				else {
					console.error(
						`✗ Error: Device "${options.device}" not found in config\n`,
					);
					console.error(
						`  Available devices: ${Object.keys(config.devices).join(", ")}`,
					);
				}
				process.exit(EXIT.CONFIG_INVALID);
			}
			devicesToDeploy = [[options.device, device]];
		}

		if (devicesToDeploy.length === 0) {
			const msg =
				"No devices configured. Add devices to your devicesdk.ts configuration file.";
			if (json)
				emitJsonError(msg, {
					code: "no_devices_configured",
					hint: "Add a device under `devices` in devicesdk.ts (or run `devicesdk init`).",
					docs: DEPLOY_DOCS,
				});
			else {
				console.error("✗ Error: No devices configured\n");
				console.error("  Add devices to your devicesdk.ts configuration file.");
			}
			process.exit(EXIT.CONFIG_INVALID);
		}

		// Build all devices first
		if (!json) {
			console.log(
				`Building ${devicesToDeploy.length} device${devicesToDeploy.length !== 1 ? "s" : ""}...`,
			);
		}

		const builtDevices: Array<{
			deviceId: string;
			script: string;
			size: number;
			entrypointName?: string;
			alerts: AlertDeclaration[];
			haEntities?: unknown[];
		}> = [];

		for (const [deviceId, device] of devicesToDeploy) {
			const mainFile = path.resolve(configDir, device.main);

			// Check if main file exists
			try {
				await fs.access(mainFile);
			} catch {
				const msg = `${deviceId}: Main file not found: ${device.main}`;
				if (json)
					emitJsonError(msg, {
						code: "main_file_missing",
						hint: "Check the device's `main` path in devicesdk.ts.",
						docs: DEPLOY_DOCS,
					});
				else console.error(`✗ ${msg}`);
				process.exit(EXIT.BUILD_ERROR);
			}

			try {
				const { size, outfile } = await buildDevice(
					deviceId,
					mainFile,
					device.className,
					buildDir,
					{},
				);
				// Catch oversized scripts locally with the same threshold the
				// server enforces - uploading one would just round-trip to a
				// 400 after a multi-minute upload on slow links.
				if (size > MAX_SCRIPT_SIZE_BYTES) {
					const msg = `${deviceId}: Script exceeds maximum size of ${formatSize(MAX_SCRIPT_SIZE_BYTES)} (${formatSize(size)})`;
					if (json)
						emitJsonError(msg, {
							code: "script_too_large",
							hint: "Trim dependencies: the bundle must fit in one device script.",
							docs: DEPLOY_DOCS,
						});
					else console.error(`✗ ${msg}`);
					process.exit(EXIT.BUILD_ERROR);
				}
				const script = await fs.readFile(outfile, "utf-8");
				builtDevices.push({
					deviceId,
					script,
					size,
					entrypointName: device.className,
					// Always sent: without `alerts` in the config, the deploy
					// removes those of the earlier version.
					alerts: device.alerts ?? [],
					haEntities: device.ha?.entities,
				});
				if (!json) console.log(`✓ Built ${deviceId} (${formatSize(size)})`);
			} catch (error) {
				const message =
					error instanceof Error ? error.message : "Unknown error";
				if (json)
					emitJsonError(`${deviceId}: Build failed - ${message}`, {
						code: "build_failed",
						hint: "Run `devicesdk build --device <id>` to see the full esbuild error.",
						docs: DEPLOY_DOCS,
					});
				else console.error(`✗ ${deviceId}: Build failed - ${message}`);
				process.exit(EXIT.BUILD_ERROR);
			}
		}

		if (options.dryRun) {
			if (json) {
				emitJsonSuccess({
					dryRun: true,
					projectId: config.projectId,
					deviceCount: builtDevices.length,
					devices: builtDevices.map((d) => ({
						deviceId: d.deviceId,
						size: d.size,
					})),
				});
				return;
			}
			console.log(
				`\n✓ Dry run complete: ${builtDevices.length} device${builtDevices.length !== 1 ? "s" : ""} would be deployed`,
			);
			return;
		}

		await ensureProjectExists(token, config.projectId, json);

		// Deploy
		if (!json) console.log(`\n⬆ Uploading to project "${config.projectId}"...`);

		const deployedVersions: JsonDeployVersion[] = [];

		if (options.device && builtDevices.length === 1) {
			// Single device upload
			const { deviceId, script, entrypointName, alerts } = builtDevices[0];
			try {
				// "created" and "updated" mean the same as in the batch path,
				// which creates missing devices; the single upload does not. Any
				// other failure of this call shows up in the upload.
				let status: "created" | "updated" = "updated";
				try {
					const currentStatus = await getDeviceStatus(
						token,
						config.projectId,
						deviceId,
					);
					status = currentStatus.current_version_id ? "updated" : "created";
				} catch (error) {
					if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
						const { name, description } = config.devices[deviceId];
						await createDevice(
							token,
							config.projectId,
							deviceId,
							name,
							description,
						);
						status = "created";
					}
				}
				const result = await uploadScript(
					token,
					config.projectId,
					deviceId,
					script,
					options.message,
					entrypointName,
					alerts,
				);
				warnAboutAlerts(deviceId, alerts.length, result.alerts);
				deployedVersions.push({
					deviceId,
					versionId: result.version_id,
					status,
					deviceRebooted: result.device_rebooted,
					rebootReason: result.reboot_reason,
					alerts: result.alerts,
				});
				if (!json) {
					const statusText = status === "created" ? "(created)" : "(updated)";
					console.log(`\n✓ ${deviceId}  ${result.version_id}  ${statusText}`);
					if (result.device_rebooted) {
						console.log(`  Device rebooted: ${result.reboot_reason}`);
					} else {
						console.log(`  Device not rebooted: ${result.reboot_reason}`);
					}
					if (result.alerts) console.log(`  ${alertCount(result.alerts)}`);
					console.log(`\nDeployed 1 device successfully`);
				}
			} catch (error) {
				if (error instanceof DeviceSDKApiError) {
					if (json)
						emitJsonError(`${deviceId}: ${error.message}`, {
							code: error.code ?? "deploy_failed",
							hint: error.hint,
							docs: error.docs ?? DEPLOY_DOCS,
						});
					else {
						console.error(`\n✗ ${deviceId}: ${error.message}`);
						if (error.hint) console.error(`  ${error.hint}`);
					}
				} else {
					throw error;
				}
				process.exit(EXIT.DEPLOY_ERROR);
			}
		} else {
			// Batch upload
			const devices: Parameters<typeof uploadScriptsBatch>[2] = {};
			for (const { deviceId, script, entrypointName, alerts } of builtDevices) {
				devices[deviceId] = { script, alerts };
				if (entrypointName) {
					devices[deviceId].entrypoint = entrypointName;
				}
			}

			try {
				const result = await uploadScriptsBatch(
					token,
					config.projectId,
					devices,
					options.message,
				);

				if (!json) console.log("");
				const failed: string[] = [];
				for (const version of result.versions) {
					if (version.status === "error") {
						failed.push(
							`${version.device_id}: ${version.error ?? "unknown error"}`,
						);
						if (!json) {
							console.error(
								`✗ ${version.device_id.padEnd(20)} ${version.error ?? "unknown error"}`,
							);
						}
						continue;
					}
					deployedVersions.push({
						deviceId: version.device_id,
						versionId: version.version_id,
						status: version.status === "created" ? "created" : "updated",
						deviceRebooted: version.device_rebooted,
						rebootReason: version.reboot_reason,
						alerts: version.alerts,
					});
					warnAboutAlerts(
						version.device_id,
						devices[version.device_id]?.alerts?.length ?? 0,
						version.alerts,
					);
					if (!json) {
						const statusText =
							version.status === "created" ? "(created)" : "(updated)";
						const rebootText = version.device_rebooted
							? "rebooted"
							: `not rebooted: ${version.reboot_reason}`;
						console.log(
							`✓ ${version.device_id.padEnd(20)} ${version.version_id}  ${statusText}  (${rebootText})${version.alerts ? `  ${alertCount(version.alerts)}` : ""}`,
						);
					}
				}

				if (failed.length > 0) {
					partialFailure = { failed, total: result.versions.length };
					if (!json) {
						console.error(
							`\n✗ Deployed ${result.versions.length - failed.length} device(s) successfully, ${failed.length} failed`,
						);
					}
				} else if (!json) {
					console.log(
						`\nDeployed ${result.versions.length} device${result.versions.length !== 1 ? "s" : ""} successfully`,
					);
				}
			} catch (error) {
				if (error instanceof DeviceSDKApiError) {
					if (json)
						emitJsonError(`Deploy failed: ${error.message}`, {
							code: error.code ?? "deploy_failed",
							hint: error.hint,
							docs: error.docs ?? DEPLOY_DOCS,
						});
					else {
						console.error(`\n✗ Deploy failed: ${error.message}`);
						if (error.hint) console.error(`  ${error.hint}`);
					}
				} else {
					throw error;
				}
				process.exit(EXIT.DEPLOY_ERROR);
			}
		}

		// Upload Home Assistant entity declarations for any devices that declared them.
		// Done after script deploy so a failed entity upload doesn't block the script.
		// On a partial failure only the devices that actually received a
		// version get their entities uploaded.
		const published = new Set(deployedVersions.map((v) => v.deviceId));
		const devicesWithEntities = builtDevices.filter(
			(d) =>
				d.haEntities && d.haEntities.length > 0 && published.has(d.deviceId),
		);
		const entityResults: Array<{
			deviceId: string;
			count?: number;
			error?: string;
		}> = [];
		if (devicesWithEntities.length > 0) {
			if (!json)
				console.log("\n⬆ Uploading Home Assistant entity declarations...");
			for (const { deviceId, haEntities } of devicesWithEntities) {
				if (!haEntities) continue;
				try {
					const result = await upsertDeviceEntities(
						token,
						config.projectId,
						deviceId,
						haEntities,
					);
					entityResults.push({ deviceId, count: result.count });
					if (!json) {
						console.log(
							`✓ ${deviceId}: ${result.count} entit${result.count === 1 ? "y" : "ies"}`,
						);
					}
				} catch (error) {
					const msg =
						error instanceof DeviceSDKApiError
							? error.message
							: error instanceof Error
								? error.message
								: "Unknown error";
					entityResults.push({ deviceId, error: msg });
					if (!json)
						console.error(`⚠ ${deviceId}: failed to upload entities - ${msg}`);
				}
			}
		}

		if (partialFailure) {
			const { failed, total } = partialFailure;
			if (json) {
				// Partial success still reports the versions that were
				// published (and any entity uploads) alongside the failure.
				emitJsonError(
					`Deploy failed for ${failed.length} of ${total} device(s): ${failed.join(" | ")}`,
					{
						code: "deploy_partial_failure",
						hint: "Fix the failed device(s) and re-run; the listed versions were published.",
						docs: DEPLOY_DOCS,
						data: {
							projectId: config.projectId,
							versions: deployedVersions,
							...(entityResults.length > 0 ? { entities: entityResults } : {}),
						},
					},
				);
			}
			process.exit(EXIT.DEPLOY_ERROR);
		}

		if (json) {
			emitJsonSuccess({
				projectId: config.projectId,
				versions: deployedVersions,
				...(entityResults.length > 0 ? { entities: entityResults } : {}),
			});
		}
	} catch (error) {
		const msg = error instanceof Error ? error.message : "Deploy failed";
		if (json)
			emitJsonError(msg, {
				code: error instanceof DeviceSDKApiError ? error.code : undefined,
				hint: error instanceof DeviceSDKApiError ? error.hint : undefined,
				docs:
					error instanceof DeviceSDKApiError && error.docs
						? error.docs
						: DEPLOY_DOCS,
			});
		else {
			console.error("✗ Error: Deploy failed\n");
			console.error(`  ${msg}`);
			if (error instanceof DeviceSDKApiError && error.hint) {
				console.error(`  ${error.hint}`);
			}
		}
		process.exit(EXIT.DEPLOY_ERROR);
	}
}
