import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { exampleQuery } from "../endpoints/examples/examples";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import type { ToolHelpers } from "./toolHelpers";

/** The gallery of ready-made automations (`examples/gallery`). */
export function registerGalleryTools(
	server: McpServer,
	{ call, guarded }: ToolHelpers,
): void {
	server.registerTool(
		"devicesdk_list_examples",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_examples.title,
			description: scopedDescription(
				"devicesdk_list_examples",
				"List the ready-made automations: thermostat, motion light, plant watering, " +
					"garage door, water leak, energy meter and more. Look here before you " +
					"write a script from nothing.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_examples,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_examples,
		},
		guarded("devicesdk_list_examples", async () =>
			call("devicesdk_list_examples", "GET", ["v1", "examples"]),
		),
	);

	server.registerTool(
		"devicesdk_get_example",
		{
			title: TOOL_ANNOTATIONS.devicesdk_get_example.title,
			description: scopedDescription(
				"devicesdk_get_example",
				"Get a tested automation with parts, wiring and script for one board. To " +
					"install it: `variables` with devicesdk_env_set, `entities` with " +
					"devicesdk_set_entities, `alerts` with devicesdk_create_alert, `panel` " +
					"added to the cards of devicesdk_get_panel, and then `script` with " +
					"devicesdk_upload_script. When it has `links`, first install one of their " +
					"`examples` on another device of the project, and pass its slug in " +
					"`links`. Tell the user the wiring.",
			),
			inputSchema: z.object({
				exampleId: z.string().min(1).max(64),
				deviceType: exampleQuery.device_type,
				deviceId: exampleQuery.device_id,
				timeZone: exampleQuery.time_zone,
				links: z
					.record(z.string().max(64), z.string().max(36))
					.optional()
					.describe(
						'Other devices that the script calls, for example { "LIGHT_DEVICE": "hall" }.',
					),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_get_example,
			annotations: TOOL_ANNOTATIONS.devicesdk_get_example,
		},
		guarded(
			"devicesdk_get_example",
			async (args: {
				exampleId: string;
				deviceType: string;
				deviceId: string;
				timeZone?: string;
				links?: Record<string, string>;
			}) =>
				call(
					"devicesdk_get_example",
					"GET",
					["v1", "examples", args.exampleId],
					{
						query: {
							device_type: args.deviceType,
							device_id: args.deviceId,
							time_zone: args.timeZone,
							links:
								Object.entries(args.links ?? {})
									.map((link) => link.join(":"))
									.join(",") || undefined,
						},
					},
				),
		),
	);
}
