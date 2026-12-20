import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import type { Scope } from "../foundation/scopes";
import { DOCS_TOOL_ROUTES, DOCS_TOOL_SCOPES } from "./docsTools";

/**
 * Tool catalogue: names, required token scope and the REST route each tool
 * re-enters (plans/016 F2.1/F2.2, catalogue in section 5.1).
 *
 * The scope is enforced by the REST route each tool re-enters (the loopback
 * call forwards the caller's own credential), so this table is documentation
 * plus the guard that every registered tool declares something. A tool that
 * branches on an argument (`update_project action=delete`, `metrics` with or
 * without a device) additionally lists its non-primary routes in
 * TOOL_EXTRA_ROUTES, with the policy the REST table declares for each, so the
 * parity test covers every path the handler can take.
 *
 * Hardware scope is required only for tools that command the physical device;
 * `upload_script`/`deploy_version`/`deploy_batch` restart the device but are
 * the normal agent write flow, so they need `write` (their descriptions say
 * so). Deletes and token rotation are `admin`.
 */
export const TOOL_SCOPES = {
	devicesdk_whoami: "read",
	devicesdk_list_projects: "read",
	devicesdk_create_project: "write",
	// Updating is `write`; the delete action is checked locally against
	// `admin` and the DELETE route also requires admin (see EXTRA_ROUTES).
	devicesdk_update_project: "write",
	devicesdk_list_devices: "read",
	devicesdk_create_device: "write",
	devicesdk_update_device: "write",
	devicesdk_device_status: "read",
	devicesdk_device_logs: "read",
	// One metrics tool for a device or a whole project (catalogue #10).
	devicesdk_metrics: "read",
	devicesdk_list_versions: "read",
	devicesdk_get_script_version: "read",
	devicesdk_get_entities: "read",
	devicesdk_device_state: "read",
	devicesdk_device_kv: "read",
	devicesdk_diagnostics: "read",
	devicesdk_env_list: "read",
	devicesdk_env_set: "write",
	devicesdk_env_delete: "write",
	devicesdk_send_command: "hardware",
	devicesdk_upload_script: "write",
	// Simulating executes the user's code (like a deploy), so it needs write.
	// The plan's initial draft said hardware; running code is not a physical
	// action, and read-only tokens must never execute scripts.
	devicesdk_simulate: "write",
	devicesdk_deploy_version: "write",
	devicesdk_deploy_batch: "write",
	devicesdk_device_token_rotate: "admin",
	// Server-wide state: the archive contains every account's data plus the
	// token HMAC secret, so creating one is admin. Listing only exposes sizes,
	// hashes and counts, but the sidecars sit on the server's state too.
	devicesdk_backup_create: "admin",
	devicesdk_backup_list: "admin",
	devicesdk_ota_keys: "admin",
	devicesdk_ota_releases: "admin",
	devicesdk_ota_trust: "admin",
	devicesdk_ota_sign: "admin",
	devicesdk_device_ota: "hardware",
	devicesdk_device_ota_status: "read",
	devicesdk_tls_status: "admin",
	// devicesdk_docs_search / devicesdk_docs_read (F2.5), both local and both
	// requiring `read`. Their module owns the table; this merge is the single
	// runtime import edge (docsTools never imports this module at runtime).
	...DOCS_TOOL_SCOPES,
} as const satisfies Record<string, Scope>;

export type ToolName = keyof typeof TOOL_SCOPES;

// Single source of truth: the same list the REST endpoint validates against
// and the firmware capability tables are drawn from. Firmware announces the
// subset it implements in the handshake, so onewire_*/dht_read reach a device
// only if that firmware supports them (otherwise: command_not_supported).
export const COMMAND_TYPES = DEVICE_COMMAND_TYPES;

/** Rate-limit class of a tool, derived from its required scope. */
export type ToolClass = "read" | "write" | "hardware" | "admin";

export function toolClass(name: ToolName): ToolClass {
	const scope = TOOL_SCOPES[name];
	if (scope === "read") return "read";
	if (scope === "write") return "write";
	// Credential lifecycle is rare and dangerous: its own, much lower bucket.
	// (The delete branches of update_project/update_device stay in `write`,
	// because the tool's declared scope is write; they are still gated by the
	// admin scope check and confirm.)
	if (scope === "admin") return "admin";
	return "hardware";
}

/**
 * The primary REST route each tool re-enters. `local` marks a tool that does
 * not loop back (the docs tools read the local FTS index) - diagnostics is not
 * local: it calls the routes listed for it (status/logs/metrics) through the
 * same helper.
 *
 * The runtime `rest` helper asserts every call against this table plus
 * TOOL_EXTRA_ROUTES, so a tool whose handler drifts to another path fails
 * loudly instead of silently depending on a different scope.
 */
export type ToolRoute = { method: string; path: string } | { local: true };

export const TOOL_ROUTES = {
	devicesdk_whoami: { method: "GET", path: "/v1/user/me" },
	devicesdk_list_projects: { method: "GET", path: "/v1/projects" },
	devicesdk_create_project: { method: "POST", path: "/v1/projects" },
	devicesdk_update_project: {
		method: "PUT",
		path: "/v1/projects/:projectId",
	},
	devicesdk_list_devices: {
		method: "GET",
		path: "/v1/projects/:projectId/devices",
	},
	devicesdk_create_device: {
		method: "POST",
		path: "/v1/projects/:projectId/devices",
	},
	devicesdk_update_device: {
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId",
	},
	devicesdk_device_status: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/status",
	},
	devicesdk_device_logs: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/logs",
	},
	devicesdk_metrics: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/metrics",
	},
	devicesdk_list_versions: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions",
	},
	devicesdk_get_script_version: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions/:versionId",
	},
	devicesdk_get_entities: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/entities",
	},
	devicesdk_device_state: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/state",
	},
	devicesdk_device_kv: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/kv",
	},
	devicesdk_diagnostics: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/status",
	},
	devicesdk_env_list: {
		method: "GET",
		path: "/v1/projects/:projectId/env",
	},
	devicesdk_env_set: {
		method: "PUT",
		path: "/v1/projects/:projectId/env",
	},
	devicesdk_env_delete: {
		method: "DELETE",
		path: "/v1/projects/:projectId/env/:key",
	},
	devicesdk_send_command: {
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/command",
	},
	devicesdk_upload_script: {
		method: "PUT",
		path: "/v1/projects/:projectId/devices/:deviceId/script",
	},
	// Simulate is local: the harness runs in a child process and never calls
	// the REST API. It reads the deployed script through an extra route below.
	devicesdk_simulate: { local: true },
	devicesdk_deploy_version: {
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions/:versionId/deploy",
	},
	devicesdk_deploy_batch: {
		method: "PUT",
		path: "/v1/projects/:projectId/scripts",
	},
	devicesdk_device_token_rotate: {
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/token",
	},
	devicesdk_backup_create: { method: "POST", path: "/v1/admin/backup" },
	devicesdk_backup_list: { method: "GET", path: "/v1/admin/backups" },
	devicesdk_ota_keys: { method: "GET", path: "/v1/admin/ota/keys" },
	devicesdk_ota_releases: { method: "GET", path: "/v1/admin/ota/releases" },
	devicesdk_ota_trust: { method: "GET", path: "/v1/admin/ota/trust" },
	devicesdk_ota_sign: { method: "POST", path: "/v1/admin/ota/sign" },
	devicesdk_device_ota: {
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/ota",
	},
	devicesdk_device_ota_status: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/ota",
	},
	devicesdk_tls_status: { method: "GET", path: "/v1/admin/tls" },
	// Docs tools read the local FTS index and never re-enter REST.
	...DOCS_TOOL_ROUTES,
} as const satisfies Record<ToolName, ToolRoute>;

/**
 * Non-primary routes a tool may call, with the policy ROUTE_SCOPES declares
 * for each. Used for argument-dependent branches (delete vs update, device vs
 * project metrics) and for tools that aggregate several reads (diagnostics).
 */
export interface ToolExtraRoute {
	method: string;
	path: string;
	policy: Scope;
}

export const TOOL_EXTRA_ROUTES = {
	// list_projects/list_devices cover "one project/device" too (catalogue
	// #2/#5), which the MCP resources use for their summaries.
	devicesdk_list_projects: [
		{ method: "GET", path: "/v1/projects/:projectId", policy: "read" },
	],
	devicesdk_list_devices: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId",
			policy: "read",
		},
	],
	devicesdk_update_project: [
		{
			method: "DELETE",
			path: "/v1/projects/:projectId",
			policy: "admin",
		},
		// Existence check before returning a delete plan.
		{ method: "GET", path: "/v1/projects/:projectId", policy: "read" },
	],
	devicesdk_update_device: [
		{
			method: "DELETE",
			path: "/v1/projects/:projectId/devices/:deviceId",
			policy: "admin",
		},
	],
	devicesdk_metrics: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/metrics",
			policy: "read",
		},
	],
	devicesdk_get_script_version: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/script",
			policy: "read",
		},
	],
	devicesdk_device_state: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/state/:entity",
			policy: "read",
		},
	],
	devicesdk_device_kv: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/kv/:key",
			policy: "read",
		},
	],
	devicesdk_diagnostics: [
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/logs",
			policy: "read",
		},
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/metrics",
			policy: "read",
		},
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/script/versions",
			policy: "read",
		},
	],
	devicesdk_simulate: [
		// Reading the deployed script when `script` is omitted (needs `read`).
		{
			method: "GET",
			path: "/v1/projects/:projectId/devices/:deviceId/script",
			policy: "read",
		},
	],
} as const satisfies Partial<Record<ToolName, readonly ToolExtraRoute[]>>;

/**
 * Appends the required scope to a tool description. A tool registered without
 * going through this helper would document no scope, and the MCP test asserts
 * every tools/list entry names its scope.
 */
export function scopedDescription(name: ToolName, description: string): string {
	return `${description} Requires the \`${TOOL_SCOPES[name]}\` token scope.`;
}
