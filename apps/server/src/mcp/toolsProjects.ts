import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { panelCards } from "../endpoints/projects/projectPanel";
import { confirmationPlan } from "./actionPlans";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import { errorEnvelope, errorResult, toolResultFromLoopback } from "./errors";
import { type PlanControls, planControls, planGate } from "./planGate";
import {
	deviceIdParam,
	planTokenParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

/** What a delete actually removes (mirrors deleteProject/deleteDevice). */
const PROJECT_DELETE_EFFECTS = [
	"Deletes the project row and every device under it (devices cascade).",
	"In the same transaction: the devices' KV, logs and usage rows, and their managed firmware tokens.",
	"Live device sessions are destroyed, so the devices stop connecting.",
	"Script blobs under the project prefix are deleted best-effort after the commit; a storage failure can leave orphaned blobs (the database rows are already gone).",
];

const DEVICE_DELETE_EFFECTS = [
	"Deletes the device row, its KV, logs and usage rows, and its managed firmware token in one transaction.",
	"Destroys the live device session, so the device stops connecting.",
	"Script blobs for this device are deleted best-effort after the commit; a storage failure can leave orphaned blobs (the database rows are already gone).",
];

/**
 * Project and device lifecycle (plans/016 catalogue #3, #4, #6, #7).
 *
 * Update and delete share one tool per resource, as the catalogue specifies.
 * The delete branch is `admin` (the REST DELETE route requires it) and needs
 * `confirm: true`; the update branch keeps the tool's `write` scope. Deleting
 * a project/device cascades to devices, scripts, logs, KV and tokens, which is
 * why it carries a plan instead of executing on a bare action value.
 */
const projectSlugParam = z
	.string()
	.regex(/^[a-z][a-z0-9-]{0,31}$/)
	.describe(
		"Project slug: lowercase letters, digits and dashes, starting with a letter (max 32).",
	);
const deviceSlugParam = z
	.string()
	.regex(/^[a-z][a-z0-9-]{0,31}$/)
	.describe(
		"Device slug: lowercase letters, digits and dashes, starting with a letter (max 32).",
	);

export function registerProjectTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const {
		call,
		rest,
		guarded,
		denyUnlessScope,
		fetchDeviceSnapshot,
		issuePlanToken,
		requirePlanToken,
	} = helpers;

	server.registerTool(
		"devicesdk_create_project",
		{
			title: TOOL_ANNOTATIONS.devicesdk_create_project.title,
			description: scopedDescription(
				"devicesdk_create_project",
				"Create a project. `projectSlug` is permanent (it is the URL segment every other " +
					"tool takes). Returns the project row; use devicesdk_list_projects to see them all.",
			),
			inputSchema: z.object({
				projectSlug: projectSlugParam,
				name: z.string().max(100).optional(),
				description: z.string().max(500).optional(),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_create_project,
			annotations: TOOL_ANNOTATIONS.devicesdk_create_project,
		},
		guarded(
			"devicesdk_create_project",
			async ({
				projectSlug,
				name,
				description,
			}: {
				projectSlug: string;
				name?: string;
				description?: string;
			}) =>
				call("devicesdk_create_project", "POST", ["v1", "projects"], {
					body: {
						project_slug: projectSlug,
						name,
						description,
					},
				}),
		),
	);

	server.registerTool(
		"devicesdk_update_project",
		{
			title: TOOL_ANNOTATIONS.devicesdk_update_project.title,
			description: scopedDescription(
				"devicesdk_update_project",
				'Rename/re-describe a project, or delete it with `action: "delete"`. Deleting ' +
					"removes the project with every device, script version, log, KV entry and token " +
					"in one transaction; it needs the `admin` scope and `confirm: true` with the " +
					"plan_token returned by the plan call, and without " +
					"confirm it returns a plan instead of deleting. The project slug cannot change.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				action: z
					.enum(["update", "delete"])
					.optional()
					.describe(
						'Default "update"; "delete" is destructive and needs admin + confirm.',
					),
				name: z.string().max(100).optional(),
				description: z.string().max(500).optional(),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required for action=delete, together with the plan_token from the plan. A UX guard; the admin scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_update_project,
			annotations: TOOL_ANNOTATIONS.devicesdk_update_project,
		},
		guarded(
			"devicesdk_update_project",
			async ({
				projectId,
				action,
				name,
				description,
				confirm,
				plan_token,
			}: {
				projectId: string;
				action?: "update" | "delete";
				name?: string;
				description?: string;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				if (action === "delete") {
					const denied = denyUnlessScope("admin");
					if (denied) return denied;
					const probe = await rest("devicesdk_update_project", "GET", [
						"v1",
						"projects",
						projectId,
					]);
					const exists = probe.status === 200;
					const actionArgs = { projectId, action: "delete" };
					const state = {
						status: probe.status,
						project:
							probe.status === 200
								? ((probe.body as { result?: unknown } | undefined)?.result ??
									null)
								: null,
					};
					if (confirm === true) {
						// Validate the plan token before existence/status branches so a
						// foreign token or changed arguments still get the plan error.
						const tokenDenied = await requirePlanToken(
							"devicesdk_update_project",
							actionArgs,
							state,
							plan_token,
						);
						if (tokenDenied) return tokenDenied;
					}
					if (probe.status === 404) {
						return errorResult(
							errorEnvelope("not_found", {
								message: `Project '${projectId}' not found.`,
								details: { projectId },
							}),
						);
					}
					if (probe.status !== 200 && probe.status !== 403) {
						return toolResultFromLoopback(probe, ["v1", "projects", projectId]);
					}
					if (confirm !== true) {
						// Do not hand back a plan for something that does not exist:
						// probe with the caller's own credential when it can read.
						const planToken = await issuePlanToken(
							"devicesdk_update_project",
							actionArgs,
							state,
						);
						return confirmationPlan({
							tool: "devicesdk_update_project",
							plan: {
								action: "delete",
								projectId,
								exists,
								effects: PROJECT_DELETE_EFFECTS,
							},
							validation: {
								exists: exists ? true : null,
								existence_check:
									probe.status === 200
										? "verified"
										: "not verified (token has no read scope)",
							},
							planToken,
							howToConfirm:
								'Show this plan to the user, then call devicesdk_update_project again with action: "delete", confirm: true and the plan_token from this plan.',
						});
					}
					return call("devicesdk_update_project", "DELETE", [
						"v1",
						"projects",
						projectId,
					]);
				}

				return call(
					"devicesdk_update_project",
					"PUT",
					["v1", "projects", projectId],
					{ body: { name, description } },
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_get_panel",
		{
			title: TOOL_ANNOTATIONS.devicesdk_get_panel.title,
			description: scopedDescription(
				"devicesdk_get_panel",
				"Get the cards of a project's Panel page in the dashboard.",
			),
			inputSchema: z.object({ projectId: projectIdParam }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_get_panel,
			annotations: TOOL_ANNOTATIONS.devicesdk_get_panel,
		},
		guarded(
			"devicesdk_get_panel",
			async ({ projectId }: { projectId: string }) =>
				call("devicesdk_get_panel", "GET", [
					"v1",
					"projects",
					projectId,
					"panel",
				]),
		),
	);

	server.registerTool(
		"devicesdk_set_panel",
		{
			title: TOOL_ANNOTATIONS.devicesdk_set_panel.title,
			description: scopedDescription(
				"devicesdk_set_panel",
				"Replace the cards of a project's Panel page: live values, charts, and " +
					"buttons, switches and sliders that call a method of a script. To add a " +
					"card, send the ones of devicesdk_get_panel too. Entities come from " +
					"devicesdk_device_state, methods from devicesdk_list_methods.",
			),
			inputSchema: z.object({ projectId: projectIdParam, cards: panelCards }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_set_panel,
			annotations: TOOL_ANNOTATIONS.devicesdk_set_panel,
		},
		guarded(
			"devicesdk_set_panel",
			async ({ projectId, cards }: { projectId: string; cards: unknown[] }) =>
				call(
					"devicesdk_set_panel",
					"PUT",
					["v1", "projects", projectId, "panel"],
					{ body: { cards } },
				),
		),
	);

	server.registerTool(
		"devicesdk_list_members",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_members.title,
			description: scopedDescription(
				"devicesdk_list_members",
				"List the people of a project: the owner and the accounts it is shared with, " +
					"with their role (`owner`, `edit` or `view`).",
			),
			inputSchema: z.object({ projectId: projectIdParam }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_members,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_members,
		},
		guarded(
			"devicesdk_list_members",
			async ({ projectId }: { projectId: string }) =>
				call("devicesdk_list_members", "GET", [
					"v1",
					"projects",
					projectId,
					"members",
				]),
		),
	);

	server.registerTool(
		"devicesdk_share_project",
		{
			title: TOOL_ANNOTATIONS.devicesdk_share_project.title,
			description: scopedDescription(
				"devicesdk_share_project",
				"Share a project with another account of this server, or change the role that it " +
					"has. `view` sees everything and changes nothing. `edit` also deploys scripts " +
					"and controls the devices. Only the owner of the project can share it.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				email: z.email().describe("The email that the person signs in with."),
				role: z.enum(["view", "edit"]),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_share_project,
			annotations: TOOL_ANNOTATIONS.devicesdk_share_project,
		},
		guarded(
			"devicesdk_share_project",
			async ({
				projectId,
				email,
				role,
			}: {
				projectId: string;
				email: string;
				role: string;
			}) =>
				call(
					"devicesdk_share_project",
					"PUT",
					["v1", "projects", projectId, "members"],
					{ body: { email, role } },
				),
		),
	);

	server.registerTool(
		"devicesdk_remove_member",
		{
			title: TOOL_ANNOTATIONS.devicesdk_remove_member.title,
			description: scopedDescription(
				"devicesdk_remove_member",
				"Stop sharing a project with an account. With your own id, leave a project that " +
					"is shared with you. Needs `confirm: true` with the plan_token from the plan.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				userId: z
					.string()
					.regex(/^[A-Za-z0-9_-]{1,64}$/)
					.describe("The user_id from devicesdk_list_members."),
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_remove_member,
			annotations: TOOL_ANNOTATIONS.devicesdk_remove_member,
		},
		guarded(
			"devicesdk_remove_member",
			async ({
				projectId,
				userId,
				...controls
			}: { projectId: string; userId: string } & PlanControls) => {
				const gate = await planGate(
					helpers,
					"devicesdk_remove_member",
					controls,
					{
						args: { projectId, userId },
						state: null,
						effects: [
							"The person loses access to the project at once. Their account and own projects stay.",
						],
					},
				);
				if (gate) return gate;
				return call("devicesdk_remove_member", "DELETE", [
					"v1",
					"projects",
					projectId,
					"members",
					userId,
				]);
			},
		),
	);

	server.registerTool(
		"devicesdk_create_device",
		{
			title: TOOL_ANNOTATIONS.devicesdk_create_device.title,
			description: scopedDescription(
				"devicesdk_create_device",
				"Create a device in a project. Returns the device row plus `flash` instructions: " +
					"the firmware image endpoint is already bound to this device's credential, so " +
					"flashing it is the next step. `deviceId` is permanent (it is the device slug " +
					"every other tool takes).",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceSlugParam,
				name: z.string().max(100).optional(),
				description: z.string().max(500).optional(),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_create_device,
			annotations: TOOL_ANNOTATIONS.devicesdk_create_device,
		},
		guarded(
			"devicesdk_create_device",
			async ({
				projectId,
				deviceId,
				name,
				description,
			}: {
				projectId: string;
				deviceId: string;
				name?: string;
				description?: string;
			}) =>
				call(
					"devicesdk_create_device",
					"POST",
					["v1", "projects", projectId, "devices"],
					{ body: { device_id: deviceId, name, description } },
					(body) => ({
						...body,
						result: {
							...(body.result as Record<string, unknown>),
							flash: {
								firmware_path: `/v1/projects/${projectId}/devices/${deviceId}/firmware`,
								instructions:
									"Download that image with a token holding the `hardware` scope and flash it over USB (`devicesdk flash <device>` does both). The image already carries this device's bound credential; reflashing is required for a new device.",
								requires_scope: "hardware",
							},
						},
					}),
				),
		),
	);

	server.registerTool(
		"devicesdk_update_device",
		{
			title: TOOL_ANNOTATIONS.devicesdk_update_device.title,
			description: scopedDescription(
				"devicesdk_update_device",
				'Rename/re-describe a device, mute its alerts, or delete it with `action: "delete"`. Deleting ' +
					"removes the device with its scripts, logs, KV, entities and token and closes " +
					"its WebSocket; it needs the `admin` scope and `confirm: true` with the " +
					"plan_token returned by the plan call, and without " +
					"confirm it returns a plan instead of deleting. The device slug cannot change.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				action: z
					.enum(["update", "delete"])
					.optional()
					.describe(
						'Default "update"; "delete" is destructive and needs admin + confirm.',
					),
				name: z.string().max(100).optional(),
				description: z.string().max(500).optional(),
				alertsMuted: z
					.boolean()
					.optional()
					.describe("Stop (true) or resume (false) the alerts of this device."),
				autoRollback: z
					.boolean()
					.optional()
					.describe(
						"Go back to the previous script version when a new one fails right after its deploy (default true).",
					),
				keepAwake: z
					.boolean()
					.optional()
					.describe(
						"Do not let the script send the device to deep sleep, to update or examine it. Turn it off afterwards.",
					),
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Required for action=delete, together with the plan_token from the plan. A UX guard; the admin scope is the control.",
					),
				plan_token: planTokenParam,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_update_device,
			annotations: TOOL_ANNOTATIONS.devicesdk_update_device,
		},
		guarded(
			"devicesdk_update_device",
			async ({
				projectId,
				deviceId,
				action,
				name,
				description,
				alertsMuted,
				autoRollback,
				keepAwake,
				confirm,
				plan_token,
			}: {
				projectId: string;
				deviceId: string;
				action?: "update" | "delete";
				name?: string;
				description?: string;
				alertsMuted?: boolean;
				autoRollback?: boolean;
				keepAwake?: boolean;
				confirm?: boolean;
				plan_token?: string;
			}) => {
				if (action === "delete") {
					const denied = denyUnlessScope("admin");
					if (denied) return denied;
					const fetched = await fetchDeviceSnapshot(projectId, deviceId);
					const { snapshot, lookup } = fetched;
					const actionArgs = { projectId, deviceId, action: "delete" };
					const state = { device: snapshot, lookup };
					if (confirm === true) {
						const tokenDenied = await requirePlanToken(
							"devicesdk_update_device",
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
							"devicesdk_update_device",
							actionArgs,
							state,
						);
						return confirmationPlan({
							tool: "devicesdk_update_device",
							plan: {
								action: "delete",
								projectId,
								deviceId,
								exists: lookup === "ok" ? true : null,
								effects: DEVICE_DELETE_EFFECTS,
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
								'Show this plan to the user, then call devicesdk_update_device again with action: "delete", confirm: true and the plan_token from this plan.',
						});
					}
					return call("devicesdk_update_device", "DELETE", [
						"v1",
						"projects",
						projectId,
						"devices",
						deviceId,
					]);
				}

				return call(
					"devicesdk_update_device",
					"PUT",
					["v1", "projects", projectId, "devices", deviceId],
					{
						body: {
							name,
							description,
							alerts_muted: alertsMuted,
							auto_rollback: autoRollback,
							keep_awake: keepAwake,
						},
					},
				);
			},
		),
	);
}
