import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ToolName } from "./catalog";

/**
 * Per-tool output contract and client annotations (plans/016 F2.2, catalogue
 * in plans/016 section 5.1).
 *
 * Every tool declares an `outputSchema`: the SDK turns it into JSON Schema for
 * `tools/list` and validates `structuredContent` on success. The top-level
 * object is always `{ success: true, result }`; error results (`isError: true`)
 * carry `{ success: false, error: <envelope> }` and are deliberately not
 * validated against this schema (the SDK skips validation when isError is set),
 * so the error envelope can stay uniform across tools.
 *
 * Output fields mirror the REST responses the tools wrap. Only fields that are
 * always present are required: extra fields are fine (Zod strips them during
 * validation) and missing optional ones are tolerated, so a REST response that
 * grows a field does not break the contract.
 */

const ok = <T extends z.ZodType>(result: T) =>
	z.object({ success: z.literal(true), result });

/**
 * A tool that can answer with a plan instead of executing (F2.3): dry_run and
 * a missing `confirm` both return this shape. `executed` is always false, so a
 * plan can never be mistaken for a completed action.
 */
const actionPlan = z.object({
	requires_confirmation: z.boolean(),
	dry_run: z.boolean(),
	executed: z.literal(false),
	plan: z.record(z.string(), z.unknown()),
	validation: z.record(z.string(), z.unknown()),
	how_to_confirm: z.string(),
});

/** A tool whose success may be either the real result or a plan. */
const okOrPlan = <T extends z.ZodType>(result: T) =>
	z.object({ success: z.literal(true), result: z.union([result, actionPlan]) });

/**
 * Lenient by design. These schemas exist so clients can discover the shape and
 * so the server can reject a truly malformed result, not to pin the REST
 * contract: the SDK validates `structuredContent` AFTER the handler ran, so a
 * schema that is stricter than reality turns a successful physical action into
 * a protocol error (the dashboard may already have rebooted the device). Every
 * object is `.passthrough()` (extra fields are fine) and any field the REST
 * layer does not guarantee is optional and/or nullable.
 */
const num = z.number().optional();
const str = z.string().optional();

const metricsTotals = z
	.object({
		messages_in: num,
		messages_out: num,
		bytes_in: num,
		bytes_out: num,
		cron_fires: num,
		connected_seconds: num,
	})
	.passthrough();

const usageBucket = metricsTotals.extend({ ts: z.number().optional() });

const scriptVersion = z
	.object({
		version_id: z.string(),
		message: z.string().nullable().optional(),
		is_current: z.boolean().optional(),
		created_at: z.number().optional(),
	})
	.passthrough();

const page = {
	page: z.number().optional(),
	per_page: z.number().optional(),
	has_more: z.boolean().optional(),
};

export const TOOL_OUTPUT_SCHEMAS = {
	// The user row can predate fields (picture, onboarding) and the API may
	// omit optional profile columns, so only `id` is required.
	devicesdk_whoami: ok(
		z
			.object({
				id: z.string(),
				name: z.string().nullable().optional(),
				picture: z.string().nullable().optional(),
				email: str,
				verified_email: num,
				created_at: num,
				onboarding_completed: num,
				limits: z.record(z.string(), z.unknown()).optional(),
				usage: z.record(z.string(), z.unknown()).optional(),
			})
			.passthrough(),
	),
	devicesdk_list_projects: ok(
		z
			.object({
				items: z
					.array(
						z
							.object({
								id: z.string().optional(),
								project_slug: z.string(),
								created_at: z.number().optional(),
								name: z.string().nullable().optional(),
							})
							.passthrough(),
					)
					.optional(),
				...page,
			})
			.passthrough(),
	),
	devicesdk_list_devices: ok(
		z
			.object({
				items: z
					.array(
						z
							.object({
								id: z.string().optional(),
								device_id: z.string(),
								name: z.string().nullable().optional(),
								description: z.string().nullable().optional(),
								current_version_id: z.string().nullable().optional(),
								last_connected_at: z.number().nullable().optional(),
								firmware_version: z.string().nullable().optional(),
								device_type: z.string().nullable().optional(),
								created_at: z.number().optional(),
								updated_at: z.number().optional(),
							})
							.passthrough(),
					)
					.optional(),
				...page,
			})
			.passthrough(),
	),
	devicesdk_device_status: ok(
		z
			.object({
				connected: z.boolean(),
				connected_since: z.number().nullable().optional(),
				last_connected_at: z.number().nullable().optional(),
				current_version_id: z.string().nullable().optional(),
				firmware_version: z.string().nullable().optional(),
				device_type: z.string().nullable().optional(),
				protocol: z.number().nullable().optional(),
				capabilities: z.array(z.string()).optional(),
				limits: z
					.object({
						max_frame_bytes: z.number().optional(),
						max_command_payload_bytes: z.number().optional(),
					})
					.nullable()
					.optional(),
			})
			.passthrough(),
	),
	// `id` is a database row id that the API is free to reshape.
	devicesdk_device_logs: ok(
		z
			.object({
				logs: z
					.array(
						z
							.object({
								id: z.string().optional(),
								level: z.string(),
								message: z.string(),
								created_at: z.number().optional(),
							})
							.passthrough(),
					)
					.optional(),
				cursor: z.string().nullable().optional(),
			})
			.passthrough(),
	),
	devicesdk_device_metrics: ok(
		z
			.object({
				window: str,
				bucket_seconds: num,
				series: z.array(usageBucket).optional(),
				totals: metricsTotals.optional(),
			})
			.passthrough(),
	),
	devicesdk_project_metrics: ok(
		z
			.object({
				window: str,
				bucket_seconds: num,
				devices: z
					.array(
						z
							.object({
								device_id: z.string(),
								name: z.string().nullable().optional(),
								series: z.array(usageBucket).optional(),
								totals: metricsTotals.optional(),
							})
							.passthrough(),
					)
					.optional(),
				totals: metricsTotals.optional(),
			})
			.passthrough(),
	),
	devicesdk_env_list: ok(
		z
			.object({
				vars: z
					.array(
						z
							.object({
								key: z.string(),
								updated_at: z.number().optional(),
							})
							.passthrough(),
					)
					.optional(),
			})
			.passthrough(),
	),
	devicesdk_list_script_versions: ok(z.array(scriptVersion)),
	devicesdk_docs_search: ok(
		z
			.object({
				query: str,
				limit: num,
				offset: num,
				total: num,
				matches: z
					.array(
						z
							.object({
								path: z.string(),
								url: z.string().optional(),
								title: str,
								heading: str,
								anchor: str,
								level: num,
								snippet: str,
								score: num,
							})
							.passthrough(),
					)
					.optional(),
			})
			.passthrough(),
	),
	devicesdk_docs_read: ok(
		z
			.object({
				path: z.string(),
				url: z.string().optional(),
				title: str,
				anchor: z.string().nullable().optional(),
				heading: z.string().nullable().optional(),
				markdown: z.string(),
				characters: num,
				truncated: z.boolean().optional(),
				notice: z.string().optional(),
			})
			.passthrough(),
	),
	devicesdk_env_set: ok(
		z.object({ count: z.number().optional() }).passthrough(),
	),
	devicesdk_env_delete: ok(
		z
			.object({ deleted: z.boolean().optional(), key: z.string() })
			.passthrough(),
	),
	// The firmware echoes whatever payload it likes; only id/type are reliable.
	devicesdk_send_command: okOrPlan(
		z
			.object({
				id: z.string().optional(),
				type: z.string(),
				payload: z.record(z.string(), z.unknown()).optional(),
			})
			.passthrough(),
	),
	devicesdk_upload_script: okOrPlan(
		z
			.object({
				version_id: z.string(),
				device_id: str,
				entrypoint: str,
				message: z.string().nullable().optional(),
				created_at: num,
				device_rebooted: z.boolean().optional(),
				reboot_reason: str,
			})
			.passthrough(),
	),
	devicesdk_deploy_version: okOrPlan(
		z
			.object({
				version_id: z.string(),
				device_id: str,
				deployed_at: num,
				device_rebooted: z.boolean().optional(),
				reboot_reason: str,
			})
			.passthrough(),
	),
} as const satisfies Record<ToolName, z.ZodType>;

/**
 * Client annotations, per the catalogue in plans/016 section 5.1.
 *
 * `readOnlyHint`/`idempotentHint` follow the catalogue. `openWorldHint` is true
 * only for `send_command`, the one tool whose effect leaves the server (it
 * commands physical hardware); every other tool reads or writes this
 * self-hosted server's own database. The MCP defaults are unsafe for this
 * server (destructive/open-world default to true), so all four are explicit.
 *
 * Destructive hints are justified one by one below because a wrong
 * `destructiveHint: false` invites clients to auto-approve an action that
 * deletes data or restarts a device.
 */
export const TOOL_ANNOTATIONS = {
	devicesdk_whoami: readTool("Who am I"),
	devicesdk_list_projects: readTool("List projects"),
	devicesdk_list_devices: readTool("List devices"),
	devicesdk_device_status: readTool("Device connection status"),
	devicesdk_device_logs: readTool("Device logs"),
	devicesdk_device_metrics: readTool("Device usage metrics"),
	devicesdk_project_metrics: readTool("Project usage metrics"),
	devicesdk_env_list: readTool("List env var keys"),
	devicesdk_list_script_versions: readTool("List script versions"),
	devicesdk_docs_search: readTool("Search DeviceSDK docs"),
	devicesdk_docs_read: readTool("Read DeviceSDK docs"),

	// Overwrites existing keys, which is destructive to the previous value, but
	// the catalogue treats a set as an idempotent write (repeating it converges
	// on the same state) and agents must be able to fix env vars without a
	// confirmation round-trip. Not read-only, not open-world.
	devicesdk_env_set: {
		title: "Set env vars",
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: false,
	},

	// DEST: removes a key and its value; the API never returns the old value, so
	// the deletion cannot be undone from an agent.
	devicesdk_env_delete: {
		title: "Delete an env var",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},

	// DEST and open-world: this tool can command physical hardware and includes
	// `reboot` (the catalogue's explicit DEST case). Annotations are static per
	// tool, so the tool is marked destructive even though most reads
	// (get_pin_state, i2c_scan, onewire_read_temp, ...) are harmless; the
	// description and the per-command classification are what distinguish them.
	// Not idempotent: resending a command repeats the physical action.
	devicesdk_send_command: {
		title: "Send a device command",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: false,
		openWorldHint: true,
	},

	// DEST: uploading deploys immediately and restarts the device (see the
	// uploadScript endpoint: it writes latest.js and triggers a reboot). It is
	// idempotent in effect - repeating the same upload leaves the device running
	// the same code - even though it creates a new version row each time.
	devicesdk_upload_script: {
		title: "Upload a script version",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},

	// DEST: deploying a version changes what runs on the device and restarts it
	// (deployVersion triggers a reboot). Re-deploying the same version converges
	// on the same state, so it is idempotent.
	devicesdk_deploy_version: {
		title: "Deploy a script version",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
} as const satisfies Record<ToolName, ToolAnnotations>;

function readTool(title: string): ToolAnnotations {
	return {
		title,
		readOnlyHint: true,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: false,
	};
}
