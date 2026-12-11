import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import {
	type LoopbackResult,
	successResult,
	toolResultFromLoopback,
} from "./errors";
import {
	deviceIdParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
	windowParam,
} from "./toolHelpers";

/**
 * One-call triage (catalogue #25): connection/capability state, the deployed
 * version, the latest errors and usage metrics, aggregated from the existing
 * read routes. Telemetry that the firmware does not send yet (heap, RSSI,
 * uptime, reset reason, queue depth) is explicitly null with a note - F4 adds
 * it - so an agent never reads a missing field as "device healthy".
 */
const TELEMETRY_NULL = {
	heap_free_bytes: null,
	rssi_dbm: null,
	uptime_seconds: null,
	reset_reason: null,
	queue_depth: null,
} as const;

const TELEMETRY_NOTE =
	"F4: firmware telemetry (heap, RSSI, uptime, reset reason, queue depth) is not collected yet; all fields are null on purpose.";

function resultOf(result: LoopbackResult): Record<string, unknown> | null {
	const body = result.body as { result?: unknown } | undefined;
	if (result.status !== 200 || !body || typeof body.result !== "object") {
		return null;
	}
	return body.result as Record<string, unknown>;
}

export function registerDiagnosticsTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const { rest, guarded } = helpers;

	server.registerTool(
		"devicesdk_diagnostics",
		{
			title: TOOL_ANNOTATIONS.devicesdk_diagnostics.title,
			description: scopedDescription(
				"devicesdk_diagnostics",
				"One-call triage for a device: connection state, firmware version, protocol, " +
					"capabilities, the deployed script version, the most recent error/warn log lines " +
					"and 1h usage metrics. `telemetry` (heap/RSSI/uptime/reset reason/queue depth) is " +
					"null until firmware telemetry lands in F4. Use devicesdk_device_logs or " +
					"devicesdk_metrics for more than this snapshot.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				window: windowParam,
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_diagnostics,
			annotations: TOOL_ANNOTATIONS.devicesdk_diagnostics,
		},
		guarded(
			"devicesdk_diagnostics",
			async ({
				projectId,
				deviceId,
				window,
			}: {
				projectId: string;
				deviceId: string;
				window?: "1h" | "12h" | "7d";
			}) => {
				const base = [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
				] as const;
				const statusResult = await rest("devicesdk_diagnostics", "GET", [
					...base,
					"status",
				]);
				if (statusResult.status !== 200) {
					return toolResultFromLoopback(statusResult, [...base, "status"]);
				}
				const status = resultOf(statusResult) ?? {};

				const [logsResult, metricsResult, versionsResult] = await Promise.all([
					rest("devicesdk_diagnostics", "GET", [...base, "logs"], {
						query: { level: "error", limit: 10 },
					}),
					rest("devicesdk_diagnostics", "GET", [...base, "metrics"], {
						query: { window },
					}),
					rest("devicesdk_diagnostics", "GET", [...base, "script", "versions"]),
				]);

				const logs = resultOf(logsResult) as {
					logs?: Record<string, unknown>[];
				} | null;
				const metrics = resultOf(metricsResult) as {
					window?: string;
					bucket_seconds?: number;
					totals?: Record<string, unknown>;
				} | null;
				const versions = (
					versionsResult.body as { result?: unknown } | undefined
				)?.result;
				const currentVersionId = status.current_version_id;
				const currentVersion =
					Array.isArray(versions) && typeof currentVersionId === "string"
						? (versions.find(
								(entry) =>
									(entry as { version_id?: string }).version_id ===
									currentVersionId,
							) as
								| {
										version_id: string;
										message?: string | null;
										created_at?: number;
								  }
								| undefined)
						: undefined;

				// Capability-dependent health hints an agent can act on.
				const warnings: string[] = [];
				if (status.connected === false) {
					warnings.push(
						"Device is not connected; commands will fail with device_offline.",
					);
				}
				if (status.connected === true && status.protocol === null) {
					warnings.push(
						"Connected without a completed capability handshake; the firmware likely needs a reflash.",
					);
				}
				if (
					Array.isArray(status.capabilities) &&
					status.capabilities.length === 0
				) {
					warnings.push(
						"No capabilities announced; commands will fail with command_not_supported.",
					);
				}
				if (!currentVersionId) {
					warnings.push("No script version is deployed on this device yet.");
				}

				return successResult({
					success: true,
					result: {
						device: { projectId, deviceId },
						status: {
							connected: status.connected,
							connected_since: status.connected_since ?? null,
							last_connected_at: status.last_connected_at ?? null,
							firmware_version: status.firmware_version ?? null,
							device_type: status.device_type ?? null,
							protocol: status.protocol ?? null,
							current_version_id: currentVersionId ?? null,
						},
						capabilities: status.capabilities ?? [],
						current_script: currentVersion
							? {
									version_id: currentVersion.version_id,
									message: currentVersion.message ?? null,
									created_at: currentVersion.created_at ?? null,
								}
							: null,
						recent_errors: logs?.logs ?? [],
						metrics: {
							window: metrics?.window ?? window ?? "1h",
							bucket_seconds: metrics?.bucket_seconds ?? null,
							totals: metrics?.totals ?? {},
						},
						warnings,
						telemetry: TELEMETRY_NULL,
						telemetry_note: TELEMETRY_NOTE,
						degraded: {
							logs: logsResult.status !== 200 ? logsResult.status : false,
							metrics:
								metricsResult.status !== 200 ? metricsResult.status : false,
							versions:
								versionsResult.status !== 200 ? versionsResult.status : false,
						},
					},
				});
			},
		),
	);
}
