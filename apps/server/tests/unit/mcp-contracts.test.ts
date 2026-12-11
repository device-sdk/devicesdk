import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { TOOL_SCOPES, type ToolName } from "../../src/mcp/catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "../../src/mcp/contracts";

const names = Object.keys(TOOL_SCOPES).sort() as ToolName[];

/**
 * Contract guard for plans/016 F2.2: every tool has an output schema and a
 * complete annotation set. The catalogue in plans/016 section 5.1 is the
 * source of the expected destructive/open-world sets, so a new tool cannot
 * silently ship without them.
 */
describe("MCP tool contracts", () => {
	test("every tool has an output schema and annotations", () => {
		expect(Object.keys(TOOL_OUTPUT_SCHEMAS).sort()).toEqual(names);
		expect(Object.keys(TOOL_ANNOTATIONS).sort()).toEqual(names);
	});

	test("output schemas convert to JSON Schema with a success/result object", () => {
		for (const name of names) {
			const json = z.toJSONSchema(TOOL_OUTPUT_SCHEMAS[name]);
			const properties = (json as { properties?: Record<string, unknown> })
				.properties;
			expect({ name, hasSuccess: Boolean(properties?.success) }).toEqual({
				name,
				hasSuccess: true,
			});
			expect({ name, hasResult: Boolean(properties?.result) }).toEqual({
				name,
				hasResult: true,
			});
		}
	});

	test("annotations are complete and use the MCP defaults deliberately", () => {
		for (const name of names) {
			const annotations = TOOL_ANNOTATIONS[name];
			expect({ name, title: typeof annotations.title }).toEqual({
				name,
				title: "string",
			});
			for (const hint of [
				"readOnlyHint",
				"destructiveHint",
				"idempotentHint",
				"openWorldHint",
			] as const) {
				expect({ name, hint, value: typeof annotations[hint] }).toEqual({
					name,
					hint,
					value: "boolean",
				});
			}
		}
	});

	test("read-only tools are never destructive or open-world", () => {
		const readOnly = names.filter((n) => TOOL_ANNOTATIONS[n].readOnlyHint);
		expect(readOnly).toEqual([
			"devicesdk_device_logs",
			"devicesdk_device_metrics",
			"devicesdk_device_status",
			"devicesdk_docs_read",
			"devicesdk_docs_search",
			"devicesdk_env_list",
			"devicesdk_list_devices",
			"devicesdk_list_projects",
			"devicesdk_list_script_versions",
			"devicesdk_project_metrics",
			"devicesdk_whoami",
		]);
		for (const name of readOnly) {
			expect(TOOL_ANNOTATIONS[name].destructiveHint).toBe(false);
			expect(TOOL_ANNOTATIONS[name].openWorldHint).toBe(false);
		}
	});

	test("exactly the catalogue's tools are destructive", () => {
		const destructive = names.filter(
			(n) => TOOL_ANNOTATIONS[n].destructiveHint,
		);
		expect(destructive).toEqual([
			"devicesdk_deploy_version",
			"devicesdk_env_delete",
			"devicesdk_send_command",
			"devicesdk_upload_script",
		]);
	});

	test("output schemas accept real-shaped payloads with nulls and extras", () => {
		// One representative success body per tool, deliberately containing the
		// nullable fields (list names, status timestamps, logs cursor, ...) and
		// fields the schema does not know about: a REST response that grows a
		// field, or a row with a null column, must never fail validation after
		// the action already ran on the device.
		const samples: Record<ToolName, unknown> = {
			devicesdk_whoami: {
				success: true,
				result: {
					id: "u1",
					email: "a@b.c",
					verified_email: 1,
					created_at: 1,
					onboarding_completed: 1,
					limits: { max_projects: 1 },
					usage: { projects: 0 },
					extra: "ignored",
				},
			},
			devicesdk_list_projects: {
				success: true,
				result: {
					items: [{ id: "p1", project_slug: "p", created_at: 1, name: null }],
					page: 1,
					per_page: 10,
					has_more: false,
				},
			},
			devicesdk_list_devices: {
				success: true,
				result: {
					items: [
						{
							id: "d1",
							device_id: "dev",
							name: null,
							description: null,
							current_version_id: null,
							last_connected_at: null,
							firmware_version: null,
							device_type: null,
							created_at: 1,
							updated_at: 1,
						},
					],
					page: 1,
					per_page: 10,
					has_more: false,
				},
			},
			devicesdk_device_status: {
				success: true,
				result: {
					connected: false,
					connected_since: null,
					last_connected_at: null,
					current_version_id: null,
					firmware_version: null,
					device_type: null,
					protocol: null,
					capabilities: [],
					limits: null,
				},
			},
			devicesdk_device_logs: {
				success: true,
				result: {
					logs: [{ level: "info", message: "hi", created_at: 1 }],
					cursor: null,
				},
			},
			devicesdk_device_metrics: {
				success: true,
				result: {
					window: "1h",
					bucket_seconds: 300,
					series: [{ ts: 1, messages_in: 1 }],
					totals: { messages_in: 1 },
					extra: true,
				},
			},
			devicesdk_project_metrics: {
				success: true,
				result: {
					window: "1h",
					bucket_seconds: 300,
					devices: [{ device_id: "dev", name: null, series: [], totals: {} }],
					totals: {},
				},
			},
			devicesdk_env_list: {
				success: true,
				result: { vars: [{ key: "FOO", updated_at: 1 }] },
			},
			devicesdk_list_script_versions: {
				success: true,
				result: [
					{ version_id: "v1", message: null, is_current: true, created_at: 1 },
				],
			},
			devicesdk_docs_search: {
				success: true,
				result: {
					query: "gpio",
					limit: 8,
					offset: 0,
					total: 1,
					matches: [
						{
							path: "/guides/x/",
							url: "https://docs.devicesdk.com/guides/x/",
							title: "X",
							heading: "H",
							anchor: "h",
							level: 2,
							snippet: "s",
							score: 1.5,
						},
					],
				},
			},
			devicesdk_docs_read: {
				success: true,
				result: {
					path: "/guides/x/",
					url: "https://docs.devicesdk.com/guides/x/",
					title: "X",
					anchor: null,
					heading: null,
					markdown: "# X",
					characters: 3,
					truncated: false,
				},
			},
			devicesdk_env_set: { success: true, result: { count: 1 } },
			devicesdk_env_delete: {
				success: true,
				result: { deleted: true, key: "FOO" },
			},
			devicesdk_send_command: {
				success: true,
				result: { id: "c1", type: "command_result", payload: {} },
			},
			devicesdk_upload_script: {
				success: true,
				result: {
					version_id: "v1",
					device_id: "dev",
					entrypoint: "Entry",
					message: null,
					created_at: 1,
					device_rebooted: true,
					reboot_reason: "Reboot command sent",
				},
			},
			devicesdk_deploy_version: {
				success: true,
				result: {
					version_id: "v1",
					device_id: "dev",
					deployed_at: 1,
					device_rebooted: false,
					reboot_reason: "Device not connected",
				},
			},
		};

		expect(Object.keys(samples).sort()).toEqual(names);
		for (const name of names) {
			const parsed = TOOL_OUTPUT_SCHEMAS[name].safeParse(samples[name]);
			expect({ name, ok: parsed.success, error: parsed.error?.issues }).toEqual(
				{ name, ok: true, error: undefined },
			);
		}
	});

	test("only send_command is open-world (it leaves the server)", () => {
		const openWorld = names.filter((n) => TOOL_ANNOTATIONS[n].openWorldHint);
		expect(openWorld).toEqual(["devicesdk_send_command"]);
		// Re-sending a hardware command repeats the physical action.
		expect(TOOL_ANNOTATIONS.devicesdk_send_command.idempotentHint).toBe(false);
	});
});
