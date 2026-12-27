import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { alertRuleFields } from "../endpoints/devices/alertRules";
import { HaEntityDeclarationSchema } from "../endpoints/devices/upsertDeviceEntities";
import { MAX_SCRIPT_SIZE_BYTES } from "../foundation/consts";
import { methodNameSchema } from "../foundation/deviceActions";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import { toolResultFromLoopback } from "./errors";
import { type PlanControls, planControls, planGate } from "./planGate";
import {
	deviceIdParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

const deviceParams = { projectId: projectIdParam, deviceId: deviceIdParam };
interface DeviceArgs {
	projectId: string;
	deviceId: string;
}
const devicePath = ({ projectId, deviceId }: DeviceArgs) => [
	"v1",
	"projects",
	projectId,
	"devices",
	deviceId,
];

interface OtaOverviewDevice {
	device_id: string;
	state: string;
	firmware_version: string | null;
	update: { build: number; approved: boolean } | null;
}

/** Script actions, webhooks, entities, Wi-Fi setup and whole-project OTA. */
export function registerDeviceTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const { call, rest, guarded } = helpers;

	server.registerTool(
		"devicesdk_call_method",
		{
			title: TOOL_ANNOTATIONS.devicesdk_call_method.title,
			description: scopedDescription(
				"devicesdk_call_method",
				"Call a public method of the script deployed on a device and return its value. " +
					"This runs the user's code, so it can move hardware: read the script first " +
					"(devicesdk_get_script_version) and confirm the intent with the user. Lifecycle " +
					"hooks (onMessage, onCron, ...) cannot be called. An offline device still runs " +
					"methods that send no command. Limit: 30 seconds.",
			),
			inputSchema: z.object({
				...deviceParams,
				method: methodNameSchema.describe(
					"Method name in the script's exported class.",
				),
				args: z
					.array(z.unknown())
					.max(16)
					.optional()
					.describe("Positional arguments (JSON values)."),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_call_method,
			annotations: TOOL_ANNOTATIONS.devicesdk_call_method,
		},
		guarded(
			"devicesdk_call_method",
			async (args: DeviceArgs & { method: string; args?: unknown[] }) =>
				call(
					"devicesdk_call_method",
					"POST",
					[...devicePath(args), "call", args.method],
					{ body: { args: args.args ?? [] } },
					(body) => ({
						...body,
						result: {
							...(body.result as Record<string, unknown>),
							content_trust: "untrusted",
							untrusted_fields: ["value"],
						},
					}),
				),
		),
	);

	server.registerTool(
		"devicesdk_list_methods",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_methods.title,
			description: scopedDescription(
				"devicesdk_list_methods",
				"List the methods of the deployed script that devicesdk_call_method can call, " +
					"with their parameters. `available: false` means that the script does not load.",
			),
			inputSchema: z.object(deviceParams),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_methods,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_methods,
		},
		guarded("devicesdk_list_methods", async (args: DeviceArgs) =>
			call("devicesdk_list_methods", "GET", [...devicePath(args), "methods"]),
		),
	);

	server.registerTool(
		"devicesdk_kv_set",
		{
			title: TOOL_ANNOTATIONS.devicesdk_kv_set.title,
			description: scopedDescription(
				"devicesdk_kv_set",
				"Write one persisted DEVICE.kv entry of a device and replace what it had. The " +
					"script sees it the next time it reads the key; a copy that it keeps in a " +
					"variable does not change. Read the current value first with devicesdk_device_kv.",
			),
			inputSchema: z.object({
				...deviceParams,
				key: z.string().min(1).max(128),
				value: z.unknown().describe("Any JSON value, up to 64 KB."),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_kv_set,
			annotations: TOOL_ANNOTATIONS.devicesdk_kv_set,
		},
		guarded(
			"devicesdk_kv_set",
			async (args: DeviceArgs & { key: string; value?: unknown }) =>
				call("devicesdk_kv_set", "PUT", [...devicePath(args), "kv", args.key], {
					body: { value: args.value },
				}),
		),
	);

	server.registerTool(
		"devicesdk_kv_delete",
		{
			title: TOOL_ANNOTATIONS.devicesdk_kv_delete.title,
			description: scopedDescription(
				"devicesdk_kv_delete",
				"Delete one persisted DEVICE.kv entry of a device. It cannot be restored.",
			),
			inputSchema: z.object({
				...deviceParams,
				key: z.string().min(1).max(512),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_kv_delete,
			annotations: TOOL_ANNOTATIONS.devicesdk_kv_delete,
		},
		guarded("devicesdk_kv_delete", async (args: DeviceArgs & { key: string }) =>
			call("devicesdk_kv_delete", "DELETE", [
				...devicePath(args),
				"kv",
				args.key,
			]),
		),
	);

	server.registerTool(
		"devicesdk_check_script",
		{
			title: TOOL_ANNOTATIONS.devicesdk_check_script.title,
			description: scopedDescription(
				"devicesdk_check_script",
				"Check a JavaScript or TypeScript device script without running or storing it: " +
					"syntax, imports and the exported class. Returns `errors` with line and column; " +
					"an empty list means that it can be uploaded. Types are not checked.",
			),
			inputSchema: z.object({
				...deviceParams,
				script: z.string().max(MAX_SCRIPT_SIZE_BYTES),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_check_script,
			annotations: TOOL_ANNOTATIONS.devicesdk_check_script,
		},
		guarded(
			"devicesdk_check_script",
			async (args: DeviceArgs & { script: string }) =>
				call(
					"devicesdk_check_script",
					"POST",
					[...devicePath(args), "script", "check"],
					{ body: { script: args.script } },
				),
		),
	);

	server.registerTool(
		"devicesdk_set_entities",
		{
			title: TOOL_ANNOTATIONS.devicesdk_set_entities.title,
			description: scopedDescription(
				"devicesdk_set_entities",
				"Replace ALL Home Assistant entity declarations of a device. Read the current " +
					"ones with devicesdk_get_entities and send them back with your change; an empty " +
					"list removes them all. A project deployed with the CLI overwrites them on the " +
					"next `devicesdk deploy`, so change `ha.entities` in its devicesdk.ts instead.",
			),
			inputSchema: z.object({
				...deviceParams,
				entities: z.array(HaEntityDeclarationSchema).max(50),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_set_entities,
			annotations: TOOL_ANNOTATIONS.devicesdk_set_entities,
		},
		guarded(
			"devicesdk_set_entities",
			async (args: DeviceArgs & { entities: unknown[] }) =>
				call(
					"devicesdk_set_entities",
					"PUT",
					[...devicePath(args), "entities"],
					{ body: { entities: args.entities } },
				),
		),
	);

	server.registerTool(
		"devicesdk_wifi_setup",
		{
			title: TOOL_ANNOTATIONS.devicesdk_wifi_setup.title,
			description: scopedDescription(
				"devicesdk_wifi_setup",
				"Name and password of the network that a device opens when it cannot join its " +
					"Wi-Fi. The user joins it with a phone to choose another network. Give the " +
					"password only to the user: whoever has it can change the device's Wi-Fi.",
			),
			inputSchema: z.object(deviceParams),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_wifi_setup,
			annotations: TOOL_ANNOTATIONS.devicesdk_wifi_setup,
		},
		guarded("devicesdk_wifi_setup", async (args: DeviceArgs) =>
			call("devicesdk_wifi_setup", "GET", [...devicePath(args), "wifi-setup"]),
		),
	);

	server.registerTool(
		"devicesdk_list_alerts",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_alerts.title,
			description: scopedDescription(
				"devicesdk_list_alerts",
				"List the alerts by value of a device and if each one is firing now. " +
					"`delivery: false` means that the server has no webhook or ntfy target, so " +
					"nothing is sent. `source` is `code` for those that come with the script " +
					"(`alerts` in devicesdk.ts): change them there, or the next deploy brings them back. Offline and script-error alerts are automatic and not here.",
			),
			inputSchema: z.object(deviceParams),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_alerts,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_alerts,
		},
		guarded("devicesdk_list_alerts", async (args: DeviceArgs) =>
			call("devicesdk_list_alerts", "GET", [...devicePath(args), "alerts"]),
		),
	);

	server.registerTool(
		"devicesdk_create_alert",
		{
			title: TOOL_ANNOTATIONS.devicesdk_create_alert.title,
			description: scopedDescription(
				"devicesdk_create_alert",
				"Notify the user when a value of a device crosses a limit, for example " +
					"temperature above 30 for 5 minutes, and again when it is back to normal. " +
					"It needs no change in the script when the script already emits the value: " +
					"see the entities with devicesdk_device_state.",
			),
			inputSchema: z.object({ ...deviceParams, ...alertRuleFields }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_create_alert,
			annotations: TOOL_ANNOTATIONS.devicesdk_create_alert,
		},
		guarded(
			"devicesdk_create_alert",
			async ({
				projectId,
				deviceId,
				...body
			}: DeviceArgs & Record<string, unknown>) =>
				call(
					"devicesdk_create_alert",
					"POST",
					[...devicePath({ projectId, deviceId }), "alerts"],
					{ body },
				),
		),
	);

	server.registerTool(
		"devicesdk_delete_alert",
		{
			title: TOOL_ANNOTATIONS.devicesdk_delete_alert.title,
			description: scopedDescription(
				"devicesdk_delete_alert",
				"Delete an alert by value of a device.",
			),
			inputSchema: z.object({
				...deviceParams,
				alertId: z.uuid().describe("The id from devicesdk_list_alerts."),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_delete_alert,
			annotations: TOOL_ANNOTATIONS.devicesdk_delete_alert,
		},
		guarded(
			"devicesdk_delete_alert",
			async ({
				projectId,
				deviceId,
				alertId,
			}: DeviceArgs & { alertId: string }) =>
				call("devicesdk_delete_alert", "DELETE", [
					...devicePath({ projectId, deviceId }),
					"alerts",
					alertId,
				]),
		),
	);

	server.registerTool(
		"devicesdk_list_webhooks",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_webhooks.title,
			description: scopedDescription(
				"devicesdk_list_webhooks",
				"List the signed webhooks of a device: id, the method each one calls, its path " +
					"and when it was last used. Secrets are never returned.",
			),
			inputSchema: z.object(deviceParams),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_webhooks,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_webhooks,
		},
		guarded("devicesdk_list_webhooks", async (args: DeviceArgs) =>
			call("devicesdk_list_webhooks", "GET", [...devicePath(args), "webhooks"]),
		),
	);

	server.registerTool(
		"devicesdk_create_webhook",
		{
			title: TOOL_ANNOTATIONS.devicesdk_create_webhook.title,
			description: scopedDescription(
				"devicesdk_create_webhook",
				"Create a URL that lets another service call one method of the device's script, " +
					"without a DeviceSDK token. The caller signs each request with the `secret`, " +
					"which is returned only once: hand it to the user, never log it. The method " +
					"receives `{ body, headers }`.",
			),
			inputSchema: z.object({ ...deviceParams, method: methodNameSchema }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_create_webhook,
			annotations: TOOL_ANNOTATIONS.devicesdk_create_webhook,
		},
		guarded(
			"devicesdk_create_webhook",
			async (args: DeviceArgs & { method: string }) =>
				call(
					"devicesdk_create_webhook",
					"POST",
					[...devicePath(args), "webhooks"],
					{ body: { method: args.method } },
				),
		),
	);

	server.registerTool(
		"devicesdk_delete_webhook",
		{
			title: TOOL_ANNOTATIONS.devicesdk_delete_webhook.title,
			description: scopedDescription(
				"devicesdk_delete_webhook",
				"Delete a webhook of a device; its URL stops working at once and cannot be " +
					"restored. Needs `confirm: true` with the plan_token from the plan.",
			),
			inputSchema: z.object({
				...deviceParams,
				webhookId: z
					.string()
					.regex(/^[a-f0-9]{1,64}$/)
					.describe("The id from devicesdk_list_webhooks."),
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_delete_webhook,
			annotations: TOOL_ANNOTATIONS.devicesdk_delete_webhook,
		},
		guarded(
			"devicesdk_delete_webhook",
			async ({
				projectId,
				deviceId,
				webhookId,
				...controls
			}: DeviceArgs & { webhookId: string } & PlanControls) => {
				const gate = await planGate(
					helpers,
					"devicesdk_delete_webhook",
					controls,
					{
						args: { projectId, deviceId, webhookId },
						state: null,
						effects: [
							"Deletes the webhook: the service that uses its URL gets 401 from now on.",
						],
					},
				);
				if (gate) return gate;
				return call("devicesdk_delete_webhook", "DELETE", [
					...devicePath({ projectId, deviceId }),
					"webhooks",
					webhookId,
				]);
			},
		),
	);

	server.registerTool(
		"devicesdk_project_ota_status",
		{
			title: TOOL_ANNOTATIONS.devicesdk_project_ota_status.title,
			description: scopedDescription(
				"devicesdk_project_ota_status",
				"Firmware state of every device in a project: the running version, whether a newer " +
					"build exists, whether an admin already approved (signed) it, and the last " +
					"update attempt.",
			),
			inputSchema: z.object({ projectId: projectIdParam }),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_project_ota_status,
			annotations: TOOL_ANNOTATIONS.devicesdk_project_ota_status,
		},
		guarded(
			"devicesdk_project_ota_status",
			async ({ projectId }: { projectId: string }) =>
				call("devicesdk_project_ota_status", "GET", [
					"v1",
					"projects",
					projectId,
					"ota",
				]),
		),
	);

	server.registerTool(
		"devicesdk_project_ota",
		{
			title: TOOL_ANNOTATIONS.devicesdk_project_ota.title,
			description: scopedDescription(
				"devicesdk_project_ota",
				"Update the firmware of every connected device of a project (or only `deviceIds`) " +
					"to the newest signed build. Each device downloads, verifies and restarts by " +
					"itself, and rolls back if it cannot reconnect. Devices that are offline, up to " +
					"date or without OTA support are skipped with a reason. Needs `confirm: true` " +
					"with the plan_token from the plan, and `read` to build the plan. Follow the " +
					"progress with devicesdk_project_ota_status.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceIds: z
					.array(deviceIdParam)
					.min(1)
					.max(1000)
					.optional()
					.describe("Device slugs; all devices when omitted."),
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_project_ota,
			annotations: TOOL_ANNOTATIONS.devicesdk_project_ota,
		},
		guarded(
			"devicesdk_project_ota",
			async ({
				projectId,
				deviceIds,
				...controls
			}: { projectId: string; deviceIds?: string[] } & PlanControls) => {
				const path = ["v1", "projects", projectId, "ota"];
				const overview = await rest("devicesdk_project_ota", "GET", path);
				if (overview.status !== 200) {
					return toolResultFromLoopback(overview, path);
				}
				const all = (
					overview.body as { result: { devices: OtaOverviewDevice[] } }
				).result.devices;
				const devices = all
					.filter((d) => !deviceIds || deviceIds.includes(d.device_id))
					.map((d) => ({
						device_id: d.device_id,
						state: d.state,
						firmware_version: d.firmware_version,
						build: d.update?.build ?? null,
						approved: d.update?.approved ?? null,
					}));
				const ready = devices.filter(
					(d) => d.state === "update_available" && d.approved === true,
				);
				const gate = await planGate(
					helpers,
					"devicesdk_project_ota",
					controls,
					{
						args: { projectId, deviceIds: deviceIds ?? null },
						state: devices,
						plan: { devices },
						validation: {
							will_update: ready.map((d) => d.device_id),
							needs_approval: devices
								.filter((d) => d.approved === false)
								.map((d) => d.device_id),
							unknown_devices: (deviceIds ?? []).filter(
								(id) => !all.some((d) => d.device_id === id),
							),
						},
						effects: [
							"Sends a signed update to each device in will_update; it stops running its script while it downloads, and restarts twice.",
							"Devices in needs_approval are skipped until an admin signs their build with devicesdk_ota_sign.",
						],
					},
				);
				if (gate) return gate;
				return call("devicesdk_project_ota", "POST", path, {
					body: {
						confirm: true,
						...(deviceIds ? { device_ids: deviceIds } : {}),
					},
				});
			},
		),
	);
}
