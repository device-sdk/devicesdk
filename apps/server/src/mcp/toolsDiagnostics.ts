import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import {
	errorEnvelope,
	errorResult,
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
 * read routes. Telemetry comes from the device handshake and is therefore
 * untrusted: every field is null when the firmware did not report it (older
 * builds, or a disconnected device). `queue_depth` is not collected yet.
 */
const TELEMETRY_NOTE =
	"Telemetry is reported by the device in its handshake (untrusted, may be absent or stale); uptime_seconds is a snapshot at handshake time and does not advance. queue_depth is not collected yet.";

const EMPTY_TELEMETRY = {
	heap_free_bytes: null,
	largest_free_block_bytes: null,
	rssi_dbm: null,
	uptime_seconds: null,
	reset_reason: null,
	queue_depth: null,
};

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
	deps: ToolDeps,
): void {
	const { rest, guarded } = helpers;
	const consumeRead = deps.consumeRateLimit;

	server.registerTool(
		"devicesdk_diagnostics",
		{
			title: TOOL_ANNOTATIONS.devicesdk_diagnostics.title,
			description: scopedDescription(
				"devicesdk_diagnostics",
				"One-call triage for a device: connection state, firmware version, protocol, " +
					"capabilities, the deployed script version, the 10 most recent error lines, the " +
					"10 most recent warning lines and usage metrics for the window (default 1h). " +
					"`last_error` is the last script error (kind + sanitized message) recorded for " +
					"the device, even if it is older than the recent_lines window. " +
					"`rollback` says that the last deploy failed right away and which version the server " +
					"went back to. " +
					"`telemetry` (heap/largest free block/RSSI/uptime/reset reason) comes from the " +
					"device handshake, is untrusted and may be null; queue_depth is not collected. " +
					"It aggregates 5 REST reads, so it spends 1 read unit for " +
					"the status plus 1 per extra read (5 total); use devicesdk_device_logs or " +
					"devicesdk_metrics when you need more than this snapshot.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				window: windowParam,
			}),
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

				// Four extra REST reads: charge one read unit each so diagnostics
				// is not a cheap way to bypass the read budget.
				for (let i = 0; i < 4; i++) {
					const decision = consumeRead("read");
					if (!decision.ok) {
						return errorResult(
							errorEnvelope("rate_limited", {
								message:
									"Rate limit exceeded for read tools on this token (diagnostics reads 5 resources).",
								details: {
									bucket: "read",
									retry_after_seconds: decision.retryAfterSeconds,
								},
							}),
						);
					}
				}

				const [errorResult_, warningResult, metricsResult, versionsResult] =
					await Promise.all([
						rest("devicesdk_diagnostics", "GET", [...base, "logs"], {
							query: { level: "error", limit: 10 },
						}),
						rest("devicesdk_diagnostics", "GET", [...base, "logs"], {
							query: { level: "warn", limit: 10 },
						}),
						rest("devicesdk_diagnostics", "GET", [...base, "metrics"], {
							query: { window },
						}),
						rest("devicesdk_diagnostics", "GET", [
							...base,
							"script",
							"versions",
						]),
					]);

				const errors = resultOf(errorResult_) as {
					logs?: Record<string, unknown>[];
				} | null;
				const warnings_ = resultOf(warningResult) as {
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

				// Handshake telemetry is device-supplied: copy only known,
				// type-checked fields and never pass raw objects through.
				const reported =
					status.telemetry && typeof status.telemetry === "object"
						? (status.telemetry as Record<string, unknown>)
						: null;
				const telemetry = {
					heap_free_bytes:
						typeof reported?.free_heap_bytes === "number"
							? reported.free_heap_bytes
							: null,
					largest_free_block_bytes:
						typeof reported?.largest_free_block_bytes === "number"
							? reported.largest_free_block_bytes
							: null,
					rssi_dbm:
						typeof reported?.rssi_dbm === "number" ? reported.rssi_dbm : null,
					uptime_seconds:
						typeof reported?.uptime_ms === "number"
							? Math.floor(reported.uptime_ms / 1000)
							: null,
					reset_reason:
						typeof reported?.reset_reason === "string"
							? reported.reset_reason
							: null,
					queue_depth: null,
				};
				const hasTelemetry = Object.values(telemetry).some((v) => v !== null);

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
							build_seq: status.build_seq ?? null,
							trust_seq: status.trust_seq ?? null,
							current_version_id: currentVersionId ?? null,
						},
						capabilities: status.capabilities ?? [],
						trust_store: {
							ota_key_ids: status.ota_key_ids ?? [],
							ca_ids: status.ca_ids ?? [],
						},
						current_script: currentVersion
							? {
									version_id: currentVersion.version_id,
									message: currentVersion.message ?? null,
									created_at: currentVersion.created_at ?? null,
								}
							: null,
						recent_errors: errors?.logs ?? [],
						recent_warnings: warnings_?.logs ?? [],
						last_error: status.last_error ?? null,
						rollback: status.rollback ?? null,
						content_trust: "untrusted",
						untrusted_fields: [
							"recent_errors[].message",
							"recent_warnings[].message",
							"last_error.message",
							"rollback.reason",
							"telemetry",
							"trust_store",
						],
						read_units: 5,
						metrics: {
							window: metrics?.window ?? window ?? "1h",
							bucket_seconds: metrics?.bucket_seconds ?? null,
							totals: metrics?.totals ?? {},
						},
						warnings,
						telemetry: hasTelemetry ? telemetry : EMPTY_TELEMETRY,
						telemetry_note: TELEMETRY_NOTE,
						degraded: {
							logs: errorResult_.status !== 200 ? errorResult_.status : false,
							warnings:
								warningResult.status !== 200 ? warningResult.status : false,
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
