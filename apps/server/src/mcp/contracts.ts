import type { ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";
import { exampleDetail, exampleList } from "../endpoints/examples/examples";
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
 * Lenient by design: these schemas let clients discover the shape and catch a
 * truly malformed result, but the SDK validates `structuredContent` AFTER the
 * handler ran. A schema stricter than reality turns a successful physical
 * action into a protocol error (the device may already have rebooted), so
 * every object is `.passthrough()` and any field the REST layer does not
 * guarantee is optional and/or nullable.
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
	plan_token: z.string(),
	how_to_confirm: z.string(),
});

/** A tool whose success may be either the real result or a plan. */
const okOrPlan = <T extends z.ZodType>(result: T) =>
	z.object({ success: z.literal(true), result: z.union([result, actionPlan]) });

/**
 * Additive advisory on an executed write result (plans/025): lets the client
 * know when a control field it sent was ignored because it was not needed.
 * Absent on normal calls.
 */
const noticeShape = z
	.object({
		code: z.string(),
		message: z.string(),
	})
	.passthrough();
const notices = z.array(noticeShape).optional();

const num = z.number().optional();
const str = z.string().optional();

const projectShape = z
	.object({
		id: z.string().optional(),
		project_slug: z.string(),
		name: z.string().nullable().optional(),
		description: z.string().nullable().optional(),
		created_at: num,
		updated_at: num,
		role: z.string().optional(),
		owner_email: z.string().optional(),
	})
	.passthrough();

const deviceShape = z
	.object({
		id: z.string().optional(),
		device_id: z.string(),
		name: z.string().nullable().optional(),
		description: z.string().nullable().optional(),
		current_version_id: z.string().nullable().optional(),
		last_connected_at: z.number().nullable().optional(),
		firmware_version: z.string().nullable().optional(),
		device_type: z.string().nullable().optional(),
		created_at: num,
		updated_at: num,
	})
	.passthrough();

const deletedShape = (key: "project_slug" | "device_id" | "user_id") =>
	z
		.object({ deleted: z.boolean().optional(), [key]: z.string() })
		.passthrough();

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
		created_at: num,
	})
	.passthrough();

const webhookShape = z
	.object({
		id: z.string(),
		method: z.string(),
		path: z.string(),
		created_at: num,
		last_used_at: z.number().nullable().optional(),
	})
	.passthrough();

const panelShape = z
	.object({ cards: z.array(z.object({ type: z.string() }).passthrough()) })
	.passthrough();

const memberShape = z
	.object({
		user_id: z.string(),
		email: z.string(),
		name: z.string().nullable(),
		role: z.string(),
		created_at: num,
	})
	.passthrough();

const alertRuleShape = z
	.object({
		id: z.string(),
		name: z.string().nullable(),
		entity_id: z.string(),
		condition: z.string(),
		value: z.union([z.number(), z.string(), z.boolean()]),
		for_seconds: num,
		firing: z.boolean(),
		fired_at: z.number().nullable(),
		source: z.string(),
		created_at: num,
	})
	.passthrough();

const tokenShape = z
	.object({
		id: z.string(),
		created_at: num,
		last_four: str,
		description: z.string().nullable().optional(),
		managed: z.boolean().optional(),
		scopes: z.array(z.string()).optional(),
		expires_at: z.number().nullable().optional(),
		last_used_at: z.number().nullable().optional(),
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
				server: z.record(z.string(), z.unknown()).optional(),
			})
			.passthrough(),
	),
	devicesdk_list_projects: ok(
		z
			.object({
				items: z.array(projectShape).optional(),
				project: projectShape.optional(),
				...page,
			})
			.passthrough(),
	),
	devicesdk_create_project: ok(projectShape),
	// Update returns the project; delete returns {deleted, project_slug}; both
	// can be preceded by a plan.
	devicesdk_update_project: okOrPlan(
		z.union([projectShape, deletedShape("project_slug")]),
	),
	devicesdk_list_devices: ok(
		z
			.object({
				items: z.array(deviceShape).optional(),
				device: deviceShape.optional(),
				...page,
			})
			.passthrough(),
	),
	// create_device adds flash instructions next to the REST device row.
	devicesdk_create_device: ok(deviceShape),
	devicesdk_update_device: okOrPlan(
		z.union([deviceShape, deletedShape("device_id")]),
	),
	devicesdk_device_status: ok(
		z
			.object({
				connected: z.boolean(),
				connected_since: z.number().nullable().optional(),
				transport: z.string().nullable().optional(),
				sleeping_until: z.number().nullable().optional(),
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
				build_seq: z.number().nullable().optional(),
				trust_seq: z.number().nullable().optional(),
				ota_key_ids: z.array(z.string()).optional(),
				ca_ids: z.array(z.string()).optional(),
				// Device-supplied at handshake time; declare the known fields
				// leniently and pass unknown ones through.
				telemetry: z
					.object({
						uptime_ms: z.number().optional(),
						free_heap_bytes: z.number().optional(),
						largest_free_block_bytes: z.number().optional(),
						rssi_dbm: z.number().optional(),
						reset_reason: z.string().optional(),
					})
					.passthrough()
					.nullable()
					.optional(),
				content_trust: str.optional(),
				untrusted_fields: z.array(z.string()).optional(),
				rollback: z
					.object({
						from_version_id: z.string().optional(),
						to_version_id: z.string().optional(),
						reason: z.string().optional(),
						at: z.number().optional(),
					})
					.nullable()
					.optional(),
				last_error: z
					.object({
						message: z.string().optional(),
						kind: z.string().optional(),
						at: z.number().optional(),
					})
					.nullable()
					.optional(),
			})
			.passthrough(),
	),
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
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	// Device metrics (series/totals) or project metrics (devices + totals).
	devicesdk_metrics: ok(
		z
			.object({
				window: str,
				bucket_seconds: num,
				series: z.array(usageBucket).optional(),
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
	devicesdk_list_versions: ok(z.array(scriptVersion)),
	// Version-specific ({version_id, message, script, created_at}) or the
	// current script ({version_id: null when none, script}).
	devicesdk_get_script_version: ok(
		z
			.object({
				version_id: z.string().nullable(),
				message: z.string().nullable().optional(),
				// null when nothing is deployed yet (no version to read).
				script: z.string().nullable(),
				characters: num,
				offset: num,
				truncated: z.boolean().optional(),
				created_at: z.number().nullable().optional(),
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	devicesdk_get_entities: ok(
		z
			.object({
				entities: z.array(z.record(z.string(), z.unknown())).optional(),
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	// Last-known value per entity, or one entity's history.
	devicesdk_device_state: ok(
		z
			.object({
				states: z
					.array(
						z
							.object({
								entity_id: z.string(),
								value: z.unknown().optional(),
								source: str,
								updated_at: num,
								created_at: num,
							})
							.passthrough(),
					)
					.optional(),
				next_cursor: z.string().nullable().optional(),
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	// Read-only device KV (`DEVICE.kv`) list or single-key read. Values are
	// device-supplied raw JSON text and may be truncated with `truncated: true`.
	devicesdk_device_kv: ok(
		z
			.object({
				entry: z
					.object({
						key: z.string(),
						value: z.string().nullable().optional(),
						updated_at: num,
						truncated: z.boolean().optional(),
						value_bytes: num,
					})
					.passthrough()
					.optional(),
				entries: z
					.array(
						z
							.object({
								key: z.string(),
								value: z.string().nullable().optional(),
								updated_at: num,
								truncated: z.boolean().optional(),
								value_bytes: num,
							})
							.passthrough(),
					)
					.optional(),
				next_cursor: z.string().nullable().optional(),
				max_value_bytes: num,
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	// Aggregated view; telemetry fields are null until F4 adds them.
	devicesdk_ota_keys: ok(
		z
			.object({
				active: z.record(z.string(), z.unknown()),
				standby: z.record(z.string(), z.unknown()),
				trust_seq: z.number(),
			})
			.passthrough(),
	),
	devicesdk_ota_releases: ok(
		z
			.object({ items: z.array(z.record(z.string(), z.unknown())) })
			.passthrough(),
	),
	devicesdk_ota_trust: ok(
		z
			.object({ items: z.array(z.record(z.string(), z.unknown())) })
			.passthrough(),
	),
	devicesdk_ota_sign: okOrPlan(
		z.object({ manifest: z.record(z.string(), z.unknown()) }).passthrough(),
	),
	devicesdk_device_ota: okOrPlan(z.object({}).passthrough()),
	devicesdk_device_ota_status: ok(z.object({}).passthrough()),
	devicesdk_tls_status: ok(z.object({}).passthrough()),
	devicesdk_diagnostics: ok(
		z
			.object({
				device: z.object({ projectId: str, deviceId: str }).passthrough(),
				status: z
					.object({
						connected: z.boolean().optional(),
						firmware_version: z.string().nullable().optional(),
						device_type: z.string().nullable().optional(),
						protocol: z.number().nullable().optional(),
						current_version_id: z.string().nullable().optional(),
					})
					.passthrough(),
				capabilities: z.array(z.string()).nullable().optional(),
				current_script: z
					.object({
						version_id: z.string().nullable().optional(),
						message: z.string().nullable().optional(),
						created_at: z.number().nullable().optional(),
					})
					.passthrough()
					.nullable()
					.optional(),
				recent_errors: z
					.array(
						z
							.object({
								level: z.string().optional(),
								message: z.string(),
								created_at: num,
							})
							.passthrough(),
					)
					.optional(),
				recent_warnings: z
					.array(
						z
							.object({
								level: z.string().optional(),
								message: z.string(),
								created_at: num,
							})
							.passthrough(),
					)
					.optional(),
				rollback: z
					.object({
						from_version_id: z.string().optional(),
						to_version_id: z.string().optional(),
						reason: z.string().optional(),
						at: z.number().optional(),
					})
					.nullable()
					.optional(),
				last_error: z
					.object({
						message: z.string().optional(),
						kind: z.string().optional(),
						at: z.number().optional(),
					})
					.nullable()
					.optional(),
				metrics: z.record(z.string(), z.unknown()).optional(),
				warnings: z.array(z.string()).optional(),
				degraded: z.record(z.string(), z.unknown()).optional(),
				read_units: num,
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
				// Device-supplied handshake telemetry; every field is null when
				// the firmware did not report it (queue_depth is not collected).
				telemetry: z.record(z.string(), z.unknown()).nullable().optional(),
				telemetry_note: str,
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
								secret: z.boolean().optional(),
							})
							.passthrough(),
					)
					.optional(),
			})
			.passthrough(),
	),
	devicesdk_env_set: ok(
		z
			.object({
				count: z.number().optional(),
				keys: z.array(z.string()).optional(),
				secret_keys: z.array(z.string()).optional(),
			})
			.passthrough(),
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
				notices,
			})
			.passthrough(),
	),
	// Simulation result. Everything the script produced is untrusted data; the
	// harness arrays are already capped by the isolated child process.
	devicesdk_simulate: ok(
		z
			.object({
				project_id: z.string(),
				device_id: z.string(),
				script_source: z.string(),
				version_id: z.string().nullable().optional(),
				script_bytes: num,
				sandboxed: z.boolean().optional(),
				ok: z.boolean(),
				steps: z.number(),
				errors: z
					.array(
						z
							.object({
								step: z.number(),
								description: str,
								message: z.string(),
							})
							.passthrough(),
					)
					.optional(),
				logs: z
					.array(
						z
							.object({
								level: z.string(),
								message: z.string(),
								at: z.number(),
							})
							.passthrough(),
					)
					.optional(),
				commands: z
					.array(
						z
							.object({
								id: z.string(),
								type: z.string(),
								payload: z.unknown().optional(),
								at: z.number(),
							})
							.passthrough(),
					)
					.optional(),
				calls: z
					.array(
						z
							.object({
								device: z.string(),
								method: z.string(),
								args: z.unknown().optional(),
								at: z.number(),
							})
							.passthrough(),
					)
					.optional(),
				state: z
					.array(
						z
							.object({
								entityId: z.string(),
								value: z.unknown().optional(),
								at: z.number(),
							})
							.passthrough(),
					)
					.optional(),
				kv: z.record(z.string(), z.unknown()).optional(),
				truncated: z.record(z.string(), z.boolean()).optional(),
				duration_ms: num,
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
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
				notices,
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
				notices,
			})
			.passthrough(),
	),
	// Batch: per-device entries, status success|partial|failed.
	devicesdk_deploy_batch: okOrPlan(
		z
			.object({
				status: z.string(),
				versions: z
					.array(
						z
							.object({
								device_id: z.string(),
								version_id: z.string(),
								status: z.string(),
								error: z.string().optional(),
								device_rebooted: z.boolean().optional(),
								reboot_reason: str,
							})
							.passthrough(),
					)
					.optional(),
				message: z.string().nullable().optional(),
			})
			.passthrough(),
	),
	// Token shown once; never persisted by the client contract.
	devicesdk_device_token_rotate: okOrPlan(
		z
			.object({
				id: z.string(),
				token: z.string(),
				last_four: z.string().optional(),
				created_at: num,
				description: str,
				scopes: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	// Backup metadata is the same shape the REST route returns; it is echoed
	// leniently so a future field cannot turn a good backup into a protocol
	// error (the archive already exists by then).
	devicesdk_backup_create: okOrPlan(
		z
			.object({
				backup: z
					.object({
						id: z.string(),
						file: z.string(),
						size: z.number(),
						sha256: z.string(),
						created_at: z.string(),
						encrypted: z.boolean(),
						totals: z
							.object({ files: num, bytes: num })
							.passthrough()
							.optional(),
						counts: z.record(z.string(), z.number()).optional(),
					})
					.passthrough(),
			})
			.passthrough(),
	),
	devicesdk_backup_list: ok(
		z
			.object({
				items: z
					.array(
						z
							.object({
								id: z.string(),
								file: z.string(),
								size: num,
								sha256: str,
								created_at: str,
								encrypted: z.boolean().optional(),
							})
							.passthrough(),
					)
					.optional(),
				count: num,
				keep: num,
				keep_pre_restore: num,
				daily: z.record(z.string(), z.unknown()).optional(),
			})
			.passthrough(),
	),
	devicesdk_backup_run: ok(
		z.object({ daily: z.record(z.string(), z.unknown()) }).passthrough(),
	),
	// The script decides what it returns.
	devicesdk_call_method: ok(
		z
			.object({
				value: z.unknown().optional(),
				content_trust: str,
				untrusted_fields: z.array(z.string()).optional(),
			})
			.passthrough(),
	),
	devicesdk_check_script: ok(
		z
			.object({
				errors: z.array(
					z
						.object({ message: z.string(), line: num, column: num })
						.passthrough(),
				),
			})
			.passthrough(),
	),
	devicesdk_set_entities: ok(z.object({ count: num }).passthrough()),
	devicesdk_kv_set: ok(z.object({ key: z.string() }).passthrough()),
	devicesdk_kv_delete: ok(
		z.object({ deleted: z.boolean(), key: z.string() }).passthrough(),
	),
	devicesdk_list_methods: ok(
		z
			.object({
				available: z.boolean(),
				methods: z.array(
					z.object({ name: z.string(), params: z.string() }).passthrough(),
				),
			})
			.passthrough(),
	),
	devicesdk_wifi_setup: ok(
		z.object({ network: z.string(), password: z.string() }).passthrough(),
	),
	devicesdk_list_examples: ok(exampleList),
	devicesdk_get_example: ok(exampleDetail),
	devicesdk_get_panel: ok(panelShape),
	devicesdk_set_panel: ok(panelShape),
	devicesdk_list_members: ok(
		z.object({ members: z.array(memberShape) }).passthrough(),
	),
	devicesdk_share_project: ok(memberShape),
	devicesdk_remove_member: okOrPlan(deletedShape("user_id")),
	devicesdk_list_alerts: ok(
		z
			.object({ rules: z.array(alertRuleShape), delivery: z.boolean() })
			.passthrough(),
	),
	devicesdk_create_alert: ok(alertRuleShape),
	devicesdk_delete_alert: ok(
		z.object({ deleted: z.boolean(), id: str }).passthrough(),
	),
	devicesdk_list_webhooks: ok(
		z.object({ webhooks: z.array(webhookShape) }).passthrough(),
	),
	// Secret shown once; never persisted by the client contract.
	devicesdk_create_webhook: ok(webhookShape.extend({ secret: z.string() })),
	devicesdk_delete_webhook: okOrPlan(
		z.object({ deleted: z.boolean(), id: str }).passthrough(),
	),
	devicesdk_project_ota_status: ok(
		z
			.object({
				releases: z.array(z.record(z.string(), z.unknown())).optional(),
				devices: z.array(
					z
						.object({
							device_id: z.string(),
							state: str,
							firmware_version: z.string().nullable().optional(),
							update: z.record(z.string(), z.unknown()).nullable().optional(),
							last_attempt: z
								.record(z.string(), z.unknown())
								.nullable()
								.optional(),
						})
						.passthrough(),
				),
			})
			.passthrough(),
	),
	devicesdk_project_ota: okOrPlan(
		z
			.object({
				sent: z.number(),
				devices: z.array(
					z
						.object({
							device_id: z.string(),
							sent: z.boolean(),
							build: num,
							code: str,
							error: str,
						})
						.passthrough(),
				),
			})
			.passthrough(),
	),
	devicesdk_list_tokens: ok(
		z
			.object({
				items: z.array(tokenShape),
				cli_tokens: z.array(tokenShape),
				...page,
			})
			.passthrough(),
	),
	// Token shown once; never persisted by the client contract.
	devicesdk_create_token: okOrPlan(tokenShape.extend({ token: z.string() })),
	devicesdk_revoke_token: okOrPlan(
		z.object({ revoked: z.boolean(), id: z.string() }).passthrough(),
	),
	devicesdk_device_token_revoke: okOrPlan(
		z.object({ revoked: z.boolean() }).passthrough(),
	),
	devicesdk_test_alert: ok(
		z
			.object({
				deliveries: z.array(
					z
						.object({
							target: z.string(),
							ok: z.boolean(),
							status: z.number().nullable().optional(),
							error: z.string().nullable().optional(),
						})
						.passthrough(),
				),
			})
			.passthrough(),
	),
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
} as const satisfies Record<ToolName, z.ZodType>;

/**
 * Client annotations, per the catalogue in plans/016 section 5.1.
 *
 * `readOnlyHint`/`idempotentHint` follow the catalogue. `openWorldHint` is true
 * for the tools whose effect leaves the server: `send_command` and
 * `call_method` (physical hardware) and `test_alert` (outbound message); every
 * other tool reads or writes this self-hosted server's own database. The MCP defaults are unsafe for this
 * server (destructive/open-world default to true), so all four are explicit.
 *
 * Destructive hints are justified one by one below because a wrong
 * `destructiveHint: false` invites clients to auto-approve an action that
 * deletes data or restarts a device. Tools with a delete action are marked
 * destructive even when the default action is an update, for the same reason
 * as send_command: annotations are static per tool.
 */
export const TOOL_ANNOTATIONS = {
	devicesdk_whoami: readTool("Who am I"),
	devicesdk_list_projects: readTool("List projects"),
	devicesdk_list_devices: readTool("List devices"),
	devicesdk_device_status: readTool("Device connection status"),
	devicesdk_device_logs: readTool("Device logs"),
	devicesdk_metrics: readTool("Usage metrics"),
	devicesdk_list_versions: readTool("List script versions"),
	devicesdk_get_script_version: readTool("Get a script"),
	devicesdk_get_entities: readTool("Get device entities"),
	devicesdk_device_state: readTool("Device entity state"),
	devicesdk_device_kv: readTool("Device KV storage"),
	devicesdk_diagnostics: readTool("Device diagnostics"),
	devicesdk_env_list: readTool("List env var keys"),
	devicesdk_docs_search: readTool("Search DeviceSDK docs"),
	devicesdk_docs_read: readTool("Read DeviceSDK docs"),

	// Creates a project/device: additive, repeating it converges on the same
	// resource or returns a conflict; nothing is deleted or restarted.
	devicesdk_create_project: writeTool("Create a project", false),
	devicesdk_create_device: writeTool("Create a device", false),

	// DEST only for `action=delete` (catalogue #4/#7); a delete removes the
	// project/device with its scripts, logs, KV and tokens in one transaction.
	devicesdk_update_project: writeTool("Update or delete a project", true),
	devicesdk_update_device: writeTool("Update or delete a device", true),

	// Overwrites existing keys, which is destructive to the previous value, but
	// the catalogue treats a set as an idempotent write (repeating it converges
	// on the same state) and agents must be able to fix env vars without a
	// confirmation round-trip. Not read-only, not open-world.
	devicesdk_env_set: writeTool("Set env vars", false),

	// DEST: removes a key and its value; the API never returns the old value, so
	// the deletion cannot be undone from an agent.
	devicesdk_env_delete: writeTool("Delete an env var", true),

	// DEST and open-world: this tool can command physical hardware and includes
	// `reboot` (the catalogue's explicit DEST case). Not idempotent: resending a
	// command repeats the physical action.
	devicesdk_send_command: {
		title: "Send a device command",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: false,
		openWorldHint: true,
	},

	// Simulates user code in an isolated child process: no device, no network,
	// no database. Not read-only (it executes the script) but not destructive
	// either, and repeating the same input converges on the same report.
	devicesdk_simulate: writeTool("Simulate a device script", false),

	// DEST: uploading deploys immediately and restarts the device. Idempotent in
	// effect - repeating the same upload leaves the device running the same
	// code - even though it creates a new version row each time.
	devicesdk_upload_script: writeTool("Upload a script version", true),
	devicesdk_deploy_version: writeTool("Deploy a script version", true),
	// Not idempotent: each call creates a new version per device.
	devicesdk_deploy_batch: writeTool(
		"Deploy scripts to many devices",
		true,
		false,
	),

	// DEST: rotation revokes the previous device token and closes the live
	// device socket, so the device must be reflashed with the new credential.
	// Not idempotent: every call mints a different credential and cuts the
	// previous one, so repeating it has a new effect each time.
	devicesdk_device_token_rotate: writeTool(
		"Rotate a device token",
		true,
		false,
	),
	// Creating an archive is not destructive, but it writes a new file per call
	// (never idempotent) and produces a secret-bearing artefact.
	devicesdk_backup_create: writeTool("Create a server backup", false, false),
	devicesdk_backup_list: readTool("List server backups"),
	devicesdk_backup_run: writeTool("Run the daily backup now", false, false),
	devicesdk_ota_keys: readTool("List OTA signing public keys"),
	devicesdk_ota_releases: readTool("List signed OTA releases"),
	devicesdk_ota_trust: readTool("List signed trust history"),
	devicesdk_ota_sign: writeTool("Sign an OTA release", false, false),
	devicesdk_device_ota: writeTool("Send a signed OTA offer", true, true),
	devicesdk_device_ota_status: readTool("Show the latest OTA attempt"),
	devicesdk_tls_status: readTool("Show TLS identity and CA fingerprint"),

	// DEST and open-world, like send_command: the method may move hardware, and
	// calling it again repeats the action.
	devicesdk_call_method: {
		title: "Call a device script method",
		readOnlyHint: false,
		destructiveHint: true,
		idempotentHint: false,
		openWorldHint: true,
	},
	devicesdk_check_script: readTool("Check a device script"),
	// DEST: replaces the whole list.
	devicesdk_set_entities: writeTool("Set device entities", true),
	devicesdk_kv_set: writeTool("Write device KV", true),
	devicesdk_kv_delete: writeTool("Delete device KV", true),
	devicesdk_list_methods: readTool("List script methods"),
	devicesdk_wifi_setup: readTool("Wi-Fi setup network"),
	devicesdk_list_examples: readTool("List the gallery of automations"),
	devicesdk_get_example: readTool("Get an automation of the gallery"),
	devicesdk_get_panel: readTool("Get the project panel"),
	// DEST: replaces every card.
	devicesdk_set_panel: writeTool("Set the project panel", true),
	devicesdk_list_members: readTool("List the people of a project"),
	devicesdk_share_project: writeTool("Share a project", false),
	devicesdk_remove_member: writeTool("Stop sharing a project", true),
	devicesdk_list_alerts: readTool("List alerts by value"),
	devicesdk_create_alert: writeTool("Create an alert by value", false, false),
	devicesdk_delete_alert: writeTool("Delete an alert by value", true),
	devicesdk_list_webhooks: readTool("List device webhooks"),
	devicesdk_create_webhook: writeTool("Create a device webhook", false, false),
	devicesdk_delete_webhook: writeTool("Delete a device webhook", true),
	devicesdk_project_ota_status: readTool("Project firmware state"),
	devicesdk_project_ota: writeTool("Update a project's firmware", true),
	devicesdk_list_tokens: readTool("List account tokens"),
	devicesdk_create_token: writeTool("Create an API token", false, false),
	devicesdk_revoke_token: writeTool("Revoke a token", true),
	devicesdk_device_token_revoke: writeTool("Revoke a device token", true),
	devicesdk_test_alert: {
		title: "Send a test alert",
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: true,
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

function writeTool(
	title: string,
	destructive: boolean,
	idempotent = true,
): ToolAnnotations {
	return {
		title,
		readOnlyHint: false,
		destructiveHint: destructive,
		idempotentHint: idempotent,
		openWorldHint: false,
	};
}
