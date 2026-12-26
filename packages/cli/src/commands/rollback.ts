import {
	DeviceSDKApiError,
	deployScriptVersion,
	listScriptVersions,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import { loadConfig } from "../utils.js";

interface RollbackOptions {
	version?: string;
	project?: string;
	config?: string;
	json?: boolean;
}

const ROLLBACK_DOCS = "https://docs.devicesdk.com/cli/deploy/#rollback";

function fail(
	message: string,
	json: boolean,
	extra: {
		code: string;
		hint?: string;
		docs?: string;
		exitCode?: number;
	},
): never {
	const docs = extra.docs ?? ROLLBACK_DOCS;
	if (json) {
		emitJsonError(message, {
			code: extra.code,
			hint: extra.hint,
			docs,
		});
	} else {
		console.error(`✗ ${message}`);
		if (extra.hint) console.error(`  ${extra.hint}`);
		console.error(`  More: ${docs}`);
	}
	process.exit(extra.exitCode ?? EXIT.DEPLOY_ERROR);
}

export default async function rollback(
	deviceId: string,
	options: RollbackOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	const device = deviceId?.trim();
	const requestedVersion = options.version?.trim();

	try {
		if (!device) {
			fail("Missing device id.", json, {
				code: "missing_device",
				hint: "Pass the device slug: `devicesdk rollback <device>`.",
				exitCode: EXIT.CONFIG_INVALID,
			});
		}
		if (options.version !== undefined && !requestedVersion) {
			fail("--version requires a non-empty version id.", json, {
				code: "invalid_version",
				hint: "Pass a version id from the dashboard's Versions page: `devicesdk rollback <device> --version <id>`.",
				exitCode: EXIT.CONFIG_INVALID,
			});
		}

		const token = await requireAuth();
		let projectId = options.project;
		if (!projectId) {
			const config = await loadConfig(options.config);
			projectId = config.projectId;
		}

		const versions = await listScriptVersions(token, projectId, device);
		const current = versions.find((version) => version.is_current);

		let targetVersionId: string;
		if (requestedVersion) {
			if (
				!versions.some((version) => version.version_id === requestedVersion)
			) {
				fail(
					`Version "${requestedVersion}" was not found for device "${device}" in project "${projectId}".`,
					json,
					{
						code: "version_not_found",
						hint: "Pick a version id from the dashboard's Versions page, or omit --version to roll back to the previous deployed version.",
					},
				);
			}
			targetVersionId = requestedVersion;
		} else {
			if (!current) {
				fail(
					`Device "${device}" has no currently deployed script version to roll back from.`,
					json,
					{
						code: "no_current_version",
						hint: `Deploy a script first with \`devicesdk deploy --device ${device}\`, or pass --version <id> to activate an existing version.`,
					},
				);
			}
			const currentIndex = versions.findIndex((version) => version.is_current);
			const previous = versions[currentIndex + 1];
			if (!previous) {
				fail(
					`Device "${device}" has no version older than the currently deployed version (${current.version_id}).`,
					json,
					{
						code: "no_previous_version",
						hint: "Pass --version <id> with a version shown in the dashboard's Versions page, or deploy the older source with `devicesdk deploy`.",
					},
				);
			}
			targetVersionId = previous.version_id;
		}

		const result = await deployScriptVersion(
			token,
			projectId,
			device,
			targetVersionId,
		);
		const data = {
			projectId,
			deviceId: device,
			versionId: result.version_id,
			previousVersionId: current?.version_id ?? null,
			deployedAt: result.deployed_at,
			deviceRebooted: result.device_rebooted,
			rebootReason: result.reboot_reason,
		};

		if (json) {
			emitJsonSuccess(data);
			return;
		}

		console.log(`✓ Rolled back ${device} to version ${result.version_id}`);
		console.log(`  Project: ${projectId}`);
		if (current) {
			console.log(`  Previous version: ${current.version_id}`);
		}
		console.log(
			result.device_rebooted
				? `  Device rebooted: ${result.reboot_reason}`
				: `  Device not rebooted: ${result.reboot_reason}`,
		);
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			const isNotFound = error.statusCode === 404;
			fail(error.message, json, {
				code: error.code ?? (isNotFound ? "not_found" : "rollback_failed"),
				hint:
					error.hint ??
					(isNotFound
						? "Check the device id and pick a version id from the dashboard's Versions page."
						: undefined),
				docs: error.docs,
				exitCode:
					error.statusCode === 401 ? EXIT.NOT_AUTHENTICATED : EXIT.DEPLOY_ERROR,
			});
		}
		throw error;
	}
}
