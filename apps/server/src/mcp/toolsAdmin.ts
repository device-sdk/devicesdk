import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { confirmationPlan } from "./actionPlans";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import { errorEnvelope, errorResult } from "./errors";
import {
	deviceIdParam,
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
	const { call, guarded, fetchDeviceSnapshot } = helpers;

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
					"and `confirm: true`; without confirm it returns a plan instead of rotating. " +
					"Budgeted on its own low `admin` rate-limit bucket.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required: rotation disconnects the device until it is reflashed. A UX guard; admin is the control.",
					),
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_device_token_rotate,
			annotations: TOOL_ANNOTATIONS.devicesdk_device_token_rotate,
		},
		guarded(
			"devicesdk_device_token_rotate",
			async ({
				projectId,
				deviceId,
				confirm,
			}: {
				projectId: string;
				deviceId: string;
				confirm?: boolean;
			}) => {
				// Never plan for a device that does not exist (the token has admin,
				// so it can always read; a missing device is a real 404).
				const { lookup } = await fetchDeviceSnapshot(projectId, deviceId);
				if (lookup === "not_found") {
					return errorResult(
						errorEnvelope("not_found", {
							message: "Project or device not found.",
							details: { projectId, deviceId },
						}),
					);
				}
				if (confirm !== true) {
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
						howToConfirm:
							"Show this plan to the user, then call devicesdk_device_token_rotate again with confirm: true. Download/flash the device firmware afterwards.",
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
}
