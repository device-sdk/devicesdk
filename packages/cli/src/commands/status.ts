import {
	DeviceSDKApiError,
	type DeviceStatus,
	getDeviceStatus,
	listDevices,
} from "../api.js";
import { requireAuth } from "../credentials.js";
import { EXIT } from "../exitCodes.js";
import { emitJsonError, emitJsonSuccess, isJsonMode } from "../output.js";
import { loadConfig } from "../utils.js";

interface StatusOptions {
	project?: string;
	device?: string;
	config?: string;
	json?: boolean;
}

function formatRelativeTime(ms: number): string {
	const seconds = Math.floor((Date.now() - ms) / 1000);
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	return `${days}d ago`;
}

function formatLastSeen(status: DeviceStatus): string {
	if (status.connected && status.connected_since !== null) {
		return `connected ${formatRelativeTime(status.connected_since)}`;
	}
	if (status.sleeping_until) {
		const seconds = Math.round((status.sleeping_until - Date.now()) / 1000);
		if (seconds < 1) return "wakes up now";
		if (seconds < 60) return `wakes up in ${seconds}s`;
		const minutes = Math.round(seconds / 60);
		return minutes < 120
			? `wakes up in ${minutes}m`
			: `wakes up in ${Math.round(minutes / 60)}h`;
	}
	if (status.last_connected_at !== null) {
		return formatRelativeTime(status.last_connected_at);
	}
	return "never";
}

function formatVersion(versionId: string | null): string {
	if (!versionId) return "-";
	return versionId.slice(0, 8);
}

function formatFirmware(s: DeviceStatus): string {
	return `${s.firmware_version ?? "unknown"}${s.device_type ? ` (${s.device_type})` : ""}`;
}

export default async function status(
	options: StatusOptions = {},
): Promise<void> {
	const json = isJsonMode(options);
	try {
		const token = await requireAuth();

		// Resolve project ID - from flag, or from config file
		let projectId: string;
		if (options.project) {
			projectId = options.project;
		} else {
			const config = await loadConfig(options.config);
			projectId = config.projectId;
		}

		// Fetch devices
		let devices: Awaited<ReturnType<typeof listDevices>>;
		try {
			devices = await listDevices(token, projectId);
		} catch (error) {
			if (error instanceof DeviceSDKApiError && error.statusCode === 404) {
				const msg = `Project "${projectId}" not found.`;
				if (json)
					emitJsonError(msg, {
						code: "project_not_found",
						hint: "Deploy the project first, or pass --project with an existing id.",
						docs: "https://docs.devicesdk.com/cli/status/",
					});
				else {
					console.error(`✗ ${msg}`);
					console.error(
						"  Deploy the project first, or pass --project with an existing id.",
					);
				}
				process.exit(EXIT.GENERIC);
			}
			throw error;
		}

		if (devices.length === 0) {
			if (json) {
				emitJsonSuccess({ projectId, devices: [] });
				return;
			}
			console.log(`Project: ${projectId}\n`);
			console.log("No devices found.");
			return;
		}

		// Filter by device if requested
		let devicesToShow = devices;
		if (options.device) {
			devicesToShow = devices.filter((d) => d.device_id === options.device);
			if (devicesToShow.length === 0) {
				const msg = `Device "${options.device}" not found in project "${projectId}".`;
				if (json)
					emitJsonError(msg, {
						code: "device_not_found",
						hint: "Run `devicesdk status` without --device to list known devices.",
						docs: "https://docs.devicesdk.com/cli/status/",
					});
				else {
					console.error(`✗ ${msg}`);
					console.error(
						"  Run `devicesdk status` without --device to list known devices.",
					);
				}
				// Unknown/missing device is an invalid argument - same class as
				// deploy's "device not found in config" (CONFIG_INVALID).
				process.exit(EXIT.CONFIG_INVALID);
			}
		}

		// Fetch live status for each device in parallel
		// Use allSettled so a single device failure doesn't abort the whole command -
		// failed devices are shown with a warning indicator instead of aborting.
		const settledStatuses = await Promise.allSettled(
			devicesToShow.map((d) => getDeviceStatus(token, projectId, d.device_id)),
		);
		const statuses: DeviceStatus[] = settledStatuses.map((result) =>
			result.status === "fulfilled"
				? result.value
				: {
						connected: false,
						connected_since: null,
						last_connected_at: null,
						current_version_id: null,
						firmware_version: null,
						device_type: null,
					},
		);
		const statusErrors: boolean[] = settledStatuses.map(
			(result) => result.status === "rejected",
		);

		if (json) {
			emitJsonSuccess({
				projectId,
				devices: devicesToShow.map((device, i) => ({
					deviceId: device.device_id,
					connected: statuses[i].connected,
					connectedSince: statuses[i].connected_since,
					sleepingUntil: statuses[i].sleeping_until ?? null,
					lastConnectedAt: statuses[i].last_connected_at,
					currentVersionId: statuses[i].current_version_id,
					firmwareVersion: statuses[i].firmware_version,
					deviceType: statuses[i].device_type,
					lastError: statuses[i].last_error ?? null,
					rollback: statuses[i].rollback ?? null,
					statusError: statusErrors[i] || undefined,
				})),
			});
			return;
		}

		const rows = devicesToShow.map((device, i) => ({ device, s: statuses[i] }));

		// Compute column widths
		const maxDeviceLen = Math.max(
			6, // "DEVICE"
			...rows.map((r) => r.device.device_id.length),
		);
		const maxVersionLen = Math.max(
			7, // "VERSION"
			...rows.map((r) => formatVersion(r.s.current_version_id).length),
		);
		const maxFirmwareLen = Math.max(
			8, // "FIRMWARE"
			...rows.map((r) => formatFirmware(r.s).length),
		);
		const maxLastSeenLen = Math.max(
			9, // "LAST SEEN"
			...statuses.map((s) => formatLastSeen(s).length),
		);

		// Print header
		console.log(`Project: ${projectId}\n`);
		const header = [
			"  DEVICE".padEnd(maxDeviceLen + 2),
			"STATUS    ",
			"VERSION".padEnd(maxVersionLen + 2),
			"FIRMWARE".padEnd(maxFirmwareLen + 2),
			"LAST SEEN".padEnd(maxLastSeenLen),
		].join("  ");
		console.log(header);
		const divider = `  ${"─".repeat(header.length - 2)}`;
		console.log(divider);

		// Print each device row
		for (let i = 0; i < devicesToShow.length; i++) {
			const device = devicesToShow[i];
			const s = statuses[i];

			const dot = statusErrors[i]
				? "⚠ error  "
				: s.connected
					? "● online "
					: s.sleeping_until
						? "◐ asleep "
						: "○ offline";
			const version = formatVersion(s.current_version_id).padEnd(
				maxVersionLen + 2,
			);
			const firmware = formatFirmware(s).padEnd(maxFirmwareLen + 2);
			const lastSeen = formatLastSeen(s).padEnd(maxLastSeenLen);

			console.log(
				`  ${device.device_id.padEnd(maxDeviceLen)}  ${dot}  ${version}  ${firmware}  ${lastSeen}`,
			);
		}

		for (let i = 0; i < devicesToShow.length; i++) {
			const rollback = statuses[i].rollback;
			if (!rollback) continue;
			console.log(
				`\n  ${devicesToShow[i].device_id} is back on version ${formatVersion(rollback.to_version_id)}: version ${formatVersion(rollback.from_version_id)} failed right after its deploy (${formatRelativeTime(rollback.at)}).`,
			);
			console.log(`    ${rollback.reason}`);
		}

		// Surface the last script error for each device that has one. The
		// message is already sanitized and truncated by the server, so print it
		// verbatim (indented) instead of re-formatting it.
		for (let i = 0; i < devicesToShow.length; i++) {
			const lastError = statuses[i].last_error;
			if (!lastError) continue;
			console.log(
				`\n  Last error on ${devicesToShow[i].device_id} (${lastError.kind}, ${formatRelativeTime(lastError.at)}):`,
			);
			for (const line of lastError.message.split("\n")) {
				console.log(`    ${line}`);
			}
		}

		console.log("");
	} catch (error) {
		if (error instanceof DeviceSDKApiError) {
			if (json)
				emitJsonError(error.message, {
					code: error.code,
					hint: error.hint,
					docs: "https://docs.devicesdk.com/cli/status/",
				});
			else {
				console.error(`✗ Error: ${error.message}`);
				if (error.hint) console.error(`  ${error.hint}`);
			}
			process.exit(EXIT.GENERIC);
		}
		throw error;
	}
}
