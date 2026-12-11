import { DEVICE_COMMAND_TYPES } from "@devicesdk/core";
import type { Scope } from "../foundation/scopes";
import { DOCS_TOOL_ROUTES, DOCS_TOOL_SCOPES } from "./docsTools";

/**
 * Tool catalogue: names, required token scope and the REST route each tool
 * re-enters (plans/016 F2.1/F2.2). Kept in one module so tools.ts, the output
 * contracts and the tests all agree on the set of tools.
 *
 * The scope is enforced by the REST route each tool re-enters (the loopback
 * call forwards the caller's own credential), so this table is documentation
 * plus the guard that every registered tool declares something.
 *
 * Hardware scope is required only for tools that command the physical device;
 * `upload_script` and `deploy_version` restart the device but are the normal
 * agent write flow, so they need `write` (their descriptions say so).
 */
export const TOOL_SCOPES = {
	devicesdk_whoami: "read",
	devicesdk_list_projects: "read",
	devicesdk_list_devices: "read",
	devicesdk_device_status: "read",
	devicesdk_device_logs: "read",
	devicesdk_device_metrics: "read",
	devicesdk_project_metrics: "read",
	devicesdk_env_list: "read",
	devicesdk_list_script_versions: "read",
	devicesdk_env_set: "write",
	devicesdk_env_delete: "write",
	devicesdk_send_command: "hardware",
	devicesdk_upload_script: "write",
	devicesdk_deploy_version: "write",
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
export type ToolClass = "read" | "write" | "hardware";

export function toolClass(name: ToolName): ToolClass {
	const scope = TOOL_SCOPES[name];
	if (scope === "read") return "read";
	if (scope === "write") return "write";
	return "hardware";
}

/**
 * The REST route each tool re-enters, used by the route-scope test to prove
 * the tool's declared scope matches the route's declared scope. `local` marks
 * a tool that does not loop back (devicesdk_docs_search reads the local FTS
 * index and checks `read` itself).
 *
 * The runtime `rest` helper asserts every call against this table, so a tool
 * whose handler drifts to another path fails loudly instead of silently
 * depending on a different scope.
 */
export type ToolRoute = { method: string; path: string } | { local: true };

export const TOOL_ROUTES = {
	devicesdk_whoami: { method: "GET", path: "/v1/user/me" },
	devicesdk_list_projects: { method: "GET", path: "/v1/projects" },
	devicesdk_list_devices: {
		method: "GET",
		path: "/v1/projects/:projectId/devices",
	},
	devicesdk_device_status: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/status",
	},
	devicesdk_device_logs: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/logs",
	},
	devicesdk_device_metrics: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/metrics",
	},
	devicesdk_project_metrics: {
		method: "GET",
		path: "/v1/projects/:projectId/metrics",
	},
	devicesdk_env_list: {
		method: "GET",
		path: "/v1/projects/:projectId/env",
	},
	devicesdk_list_script_versions: {
		method: "GET",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions",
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
	devicesdk_deploy_version: {
		method: "POST",
		path: "/v1/projects/:projectId/devices/:deviceId/script/versions/:versionId/deploy",
	},
	// Docs tools read the local FTS index and never re-enter REST.
	...DOCS_TOOL_ROUTES,
} as const satisfies Record<ToolName, ToolRoute>;

/**
 * Appends the required scope to a tool description. A tool registered without
 * going through this helper would document no scope, and the MCP test asserts
 * every tools/list entry names its scope.
 */
export function scopedDescription(name: ToolName, description: string): string {
	return `${description} Requires the \`${TOOL_SCOPES[name]}\` token scope.`;
}
