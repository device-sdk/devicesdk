import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
	test("the docs tool catalogue lists every catalogued tool", () => {
		const mcpDocs = readFileSync(
			fileURLToPath(
				new URL(
					"../../../../apps/docs/src/content/docs/mcp.md",
					import.meta.url,
				),
			),
			"utf8",
		);
		const start = mcpDocs.indexOf("## Tools\n");
		const end = mcpDocs.indexOf("\n## Confirm an action", start);
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		const listed = [
			...new Set(
				[
					...mcpDocs
						.slice(start, end)
						.matchAll(/^\| `(devicesdk_[a-z0-9_]+)` \|/gm),
				].map((match) => match[1]),
			),
		].sort();
		expect(listed).toEqual(names);
	});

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

	test("ignored-control write tools declare optional notices in their output schema", () => {
		for (const name of [
			"devicesdk_send_command",
			"devicesdk_upload_script",
			"devicesdk_deploy_version",
		] as const) {
			const json = JSON.stringify(z.toJSONSchema(TOOL_OUTPUT_SCHEMAS[name]));
			expect({ name, hasNotices: json.includes('"notices"') }).toEqual({
				name,
				hasNotices: true,
			});
		}
	});

	test("plan-capable tools declare plan_token in their output schema", () => {
		for (const name of [
			"devicesdk_send_command",
			"devicesdk_upload_script",
			"devicesdk_deploy_version",
			"devicesdk_deploy_batch",
			"devicesdk_update_project",
			"devicesdk_update_device",
			"devicesdk_device_token_rotate",
			"devicesdk_backup_create",
			"devicesdk_ota_sign",
			"devicesdk_device_ota",
			"devicesdk_project_ota",
			"devicesdk_delete_webhook",
			"devicesdk_remove_member",
			"devicesdk_create_token",
			"devicesdk_revoke_token",
			"devicesdk_device_token_revoke",
		] as const) {
			const json = JSON.stringify(z.toJSONSchema(TOOL_OUTPUT_SCHEMAS[name]));
			expect({ name, hasPlanToken: json.includes('"plan_token"') }).toEqual({
				name,
				hasPlanToken: true,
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
			"devicesdk_backup_list",
			"devicesdk_check_script",
			"devicesdk_device_kv",
			"devicesdk_device_logs",
			"devicesdk_device_ota_status",
			"devicesdk_device_state",
			"devicesdk_device_status",
			"devicesdk_diagnostics",
			"devicesdk_docs_read",
			"devicesdk_docs_search",
			"devicesdk_env_list",
			"devicesdk_get_entities",
			"devicesdk_get_example",
			"devicesdk_get_panel",
			"devicesdk_get_script_version",
			"devicesdk_list_alerts",
			"devicesdk_list_devices",
			"devicesdk_list_examples",
			"devicesdk_list_members",
			"devicesdk_list_methods",
			"devicesdk_list_projects",
			"devicesdk_list_tokens",
			"devicesdk_list_versions",
			"devicesdk_list_webhooks",
			"devicesdk_metrics",
			"devicesdk_ota_keys",
			"devicesdk_ota_releases",
			"devicesdk_ota_trust",
			"devicesdk_project_ota_status",
			"devicesdk_tls_status",
			"devicesdk_whoami",
			"devicesdk_wifi_setup",
		]);
		for (const name of readOnly) {
			expect(TOOL_ANNOTATIONS[name].destructiveHint).toBe(false);
			expect(TOOL_ANNOTATIONS[name].openWorldHint).toBe(false);
		}
	});

	test("mutating tools that mint new state are not idempotent", () => {
		// Rotating mints a new credential every call; a batch deploy creates a
		// new version per device. Deleting twice converges, so deletes stay
		// idempotent.
		expect(TOOL_ANNOTATIONS.devicesdk_device_token_rotate.idempotentHint).toBe(
			false,
		);
		expect(TOOL_ANNOTATIONS.devicesdk_deploy_batch.idempotentHint).toBe(false);
		expect(TOOL_ANNOTATIONS.devicesdk_update_project.idempotentHint).toBe(true);
		expect(TOOL_ANNOTATIONS.devicesdk_update_device.idempotentHint).toBe(true);
	});

	test("exactly the catalogue's tools are destructive", () => {
		const destructive = names.filter(
			(n) => TOOL_ANNOTATIONS[n].destructiveHint,
		);
		expect(destructive).toEqual([
			"devicesdk_call_method",
			"devicesdk_delete_alert",
			"devicesdk_delete_webhook",
			"devicesdk_deploy_batch",
			"devicesdk_deploy_version",
			"devicesdk_device_ota",
			"devicesdk_device_token_revoke",
			"devicesdk_device_token_rotate",
			"devicesdk_env_delete",
			"devicesdk_kv_delete",
			"devicesdk_kv_set",
			"devicesdk_project_ota",
			"devicesdk_remove_member",
			"devicesdk_revoke_token",
			"devicesdk_send_command",
			"devicesdk_set_entities",
			"devicesdk_set_panel",
			"devicesdk_update_device",
			"devicesdk_update_project",
			"devicesdk_upload_script",
		]);
	});

	test("only the tools whose effect leaves the server are open-world", () => {
		const openWorld = names.filter((n) => TOOL_ANNOTATIONS[n].openWorldHint);
		expect(openWorld).toEqual([
			"devicesdk_call_method",
			"devicesdk_send_command",
			"devicesdk_test_alert",
		]);
		// Re-sending a hardware command repeats the physical action.
		expect(TOOL_ANNOTATIONS.devicesdk_send_command.idempotentHint).toBe(false);
	});
});
