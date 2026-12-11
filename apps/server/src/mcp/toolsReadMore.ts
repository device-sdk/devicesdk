import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import {
	deviceIdParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
	windowParam,
} from "./toolHelpers";

/**
 * Read tools added by the F2.4 catalogue that are not plain single-route
 * reads: metrics (device or project), versions/script, entities.
 */
export function registerReadMoreTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const { call, guarded } = helpers;

	server.registerTool(
		"devicesdk_metrics",
		{
			title: TOOL_ANNOTATIONS.devicesdk_metrics.title,
			description: scopedDescription(
				"devicesdk_metrics",
				"Usage metrics over a time window: pass `deviceId` for one device (series + totals) " +
					"or omit it for every device in the project (per-device series + project totals). " +
					"Buckets are 5 minutes; windows are 1h (default), 12h or 7d.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam.optional(),
				window: windowParam,
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_metrics,
			annotations: TOOL_ANNOTATIONS.devicesdk_metrics,
		},
		guarded(
			"devicesdk_metrics",
			async ({
				projectId,
				deviceId,
				window,
			}: {
				projectId: string;
				deviceId?: string;
				window?: "1h" | "12h" | "7d";
			}) =>
				deviceId
					? call(
							"devicesdk_metrics",
							"GET",
							["v1", "projects", projectId, "devices", deviceId, "metrics"],
							{ query: { window } },
						)
					: call(
							"devicesdk_metrics",
							"GET",
							["v1", "projects", projectId, "metrics"],
							{ query: { window } },
						),
		),
	);

	server.registerTool(
		"devicesdk_list_versions",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_versions.title,
			description: scopedDescription(
				"devicesdk_list_versions",
				"List every uploaded script version for a device, newest first, flagging which " +
					"one is currently deployed (is_current). Use devicesdk_get_script_version to " +
					"read the code of one of them.",
			),
			inputSchema: { projectId: projectIdParam, deviceId: deviceIdParam },
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_versions,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_versions,
		},
		guarded(
			"devicesdk_list_versions",
			async ({
				projectId,
				deviceId,
			}: {
				projectId: string;
				deviceId: string;
			}) =>
				call("devicesdk_list_versions", "GET", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"script",
					"versions",
				]),
		),
	);

	server.registerTool(
		"devicesdk_get_script_version",
		{
			title: TOOL_ANNOTATIONS.devicesdk_get_script_version.title,
			description: scopedDescription(
				"devicesdk_get_script_version",
				"Read script code: with `versionId` it returns that uploaded version's code and " +
					"metadata; without it, the script currently deployed on the device (version_id " +
					"null when nothing is deployed yet).",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				// Version ids are server-minted UUIDs (crypto.randomUUID()).
				versionId: z
					.string()
					.regex(
						/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
					)
					.optional()
					.describe(
						"Version id from devicesdk_list_versions; omit for current script.",
					),
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_get_script_version,
			annotations: TOOL_ANNOTATIONS.devicesdk_get_script_version,
		},
		guarded(
			"devicesdk_get_script_version",
			async ({
				projectId,
				deviceId,
				versionId,
			}: {
				projectId: string;
				deviceId: string;
				versionId?: string;
			}) =>
				versionId
					? call("devicesdk_get_script_version", "GET", [
							"v1",
							"projects",
							projectId,
							"devices",
							deviceId,
							"script",
							"versions",
							versionId,
						])
					: call("devicesdk_get_script_version", "GET", [
							"v1",
							"projects",
							projectId,
							"devices",
							deviceId,
							"script",
						]),
		),
	);

	server.registerTool(
		"devicesdk_get_entities",
		{
			title: TOOL_ANNOTATIONS.devicesdk_get_entities.title,
			description: scopedDescription(
				"devicesdk_get_entities",
				"Read the Home Assistant entity declarations a device published (id, name, type, " +
					"state/attributes sources). Useful before editing a script that emits state.",
			),
			inputSchema: { projectId: projectIdParam, deviceId: deviceIdParam },
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_get_entities,
			annotations: TOOL_ANNOTATIONS.devicesdk_get_entities,
		},
		guarded(
			"devicesdk_get_entities",
			async ({
				projectId,
				deviceId,
			}: {
				projectId: string;
				deviceId: string;
			}) =>
				call("devicesdk_get_entities", "GET", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"entities",
				]),
		),
	);
}
