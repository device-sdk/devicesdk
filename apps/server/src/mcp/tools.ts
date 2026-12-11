import { ENV_VAR_KEY_REGEX } from "@devicesdk/core";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { hasScope, type Scope, scopeHint } from "../foundation/scopes";
import { searchDocs } from "./docsSearch";

/**
 * Required token scope for every tool, in one place (plans/016 F1.1). The
 * scope is enforced by the REST route each tool re-enters (the loopback call
 * forwards the caller's own credential), so this table is documentation plus
 * the guard that every registered tool declares something.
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
	devicesdk_docs_search: "read",
	devicesdk_env_set: "write",
	devicesdk_env_delete: "write",
	devicesdk_send_command: "hardware",
	devicesdk_upload_script: "write",
	devicesdk_deploy_version: "write",
} as const satisfies Record<string, Scope>;

type ToolName = keyof typeof TOOL_SCOPES;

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
type ToolRoute = { method: string; path: string } | { local: true };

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
	devicesdk_docs_search: { local: true },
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
} as const satisfies Record<ToolName, ToolRoute>;

/** Shape check: the concrete segments must match the declared template. */
function assertToolRoute(
	name: ToolName,
	method: string,
	segments: string[],
): void {
	const route = TOOL_ROUTES[name];
	if ("local" in route) {
		throw new Error(`Tool ${name} is local and must not re-enter REST`);
	}
	const expected = route.path.split("/").filter(Boolean);
	const drifted =
		route.method !== method ||
		expected.length !== segments.length ||
		expected.some(
			(segment, index) =>
				!segment.startsWith(":") && segment !== segments[index],
		);
	if (drifted) {
		throw new Error(
			`Tool ${name} re-entered ${method} /${segments.join("/")} but TOOL_ROUTES declares ${route.method} ${route.path}`,
		);
	}
}

/**
 * Appends the required scope to a tool description. A tool registered without
 * going through this helper would document no scope, and the MCP test asserts
 * every tools/list entry names its scope.
 */
function scopedDescription(name: ToolName, description: string): string {
	return `${description} Requires the \`${TOOL_SCOPES[name]}\` token scope.`;
}

/** Result of an in-process loopback call against the REST API. */
export interface LoopbackResult {
	status: number;
	/** Parsed JSON body, or undefined if the response wasn't JSON. */
	body: unknown;
}

/**
 * Re-enters the Hono app for a given method/path as the same authenticated
 * user that called /mcp - see `route.ts` for how this is constructed. Tools
 * never talk to the database directly; they wrap the existing REST API so
 * validation, limits, and response shapes stay in exactly one place.
 *
 * `segments` are the raw (unencoded) path segments; the loopback
 * implementation URL-encodes each one itself, so no user-controlled value can
 * introduce extra path segments, query/fragment syntax, or `..` traversal.
 */
export type LoopbackFn = (
	method: string,
	segments: string[],
	opts?: {
		query?: Record<string, string | number | undefined>;
		body?: unknown;
	},
) => Promise<LoopbackResult>;

export interface ToolDeps {
	loopback: LoopbackFn;
	/** Path to the build-time SQLite FTS5 docs index (see ../config.ts). */
	docsIndexPath: string;
	/** Scopes of the credential that authenticated the /mcp request. */
	scopes: readonly Scope[];
}

interface ApiEnvelope {
	success?: boolean;
	[key: string]: unknown;
}

/**
 * Converts a loopback REST response into an MCP tool result: the JSON body
 * pretty-printed as text content, with `isError` mirroring the REST envelope's
 * `success` flag - the same convention the retired packages/mcp stdio server
 * used (JSON.stringify(result, null, 2) + isError: !result.success).
 */
function toToolResult(result: LoopbackResult): CallToolResult {
	const body = (
		result.body === undefined || result.body === null
			? {
					success: false,
					error: `Empty or non-JSON response (HTTP ${result.status})`,
				}
			: result.body
	) as ApiEnvelope;
	return {
		content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
		isError: body.success !== true,
	};
}

// Every project/device path parameter is the URL *slug* (project_slug /
// device_slug) - the same identifiers devicesdk_list_projects /
// devicesdk_list_devices return as `project_slug` / `device_id` in their
// result payloads - NOT the internal `id` UUID also present in those list
// responses. Every description below says so explicitly so an agent doesn't
// feed a UUID and get 404s.
//
// The regexes mirror the server's own slug rules (createProject.ts /
// createDevice.ts). They also double as a security boundary: slugs become URL
// path segments in the in-process loopback, so anything outside the slug
// charset (no "/", no ".", no "?") is rejected here rather than ever reaching
// `new URL(...)`.
const slugRegex = /^[a-z][a-z0-9-]{0,35}$/;
const projectIdParam = z
	.string()
	.regex(slugRegex)
	.describe(
		"Project slug (the project_slug field from devicesdk_list_projects - not the id UUID).",
	);
const deviceIdParam = z
	.string()
	.regex(slugRegex)
	.describe(
		"Device slug (the device_id field from devicesdk_list_devices - not the id UUID).",
	);
const windowParam = z
	.enum(["1h", "12h", "7d"])
	.optional()
	.describe("Metrics time window. Defaults to 1h.");

// Mirrors sendCommand.ts's VALID_COMMAND_TYPES. The REST endpoint remains the
// source of truth for validation (an unrecognized type still comes back as a
// clear 400 through the loopback); this local copy exists only so the tool's
// JSON schema documents the legal values to the calling agent.
const COMMAND_TYPES = [
	"set_gpio_state",
	"get_pin_state",
	"set_pwm_state",
	"set_pin_config",
	"i2c_scan",
	"i2c_read",
	"i2c_write",
	"i2c_configure",
	"i2c_batch_write",
	"display_update",
	"configure_gpio_input_monitoring",
	"reboot",
	"get_temperature",
	"watchdog_configure",
	"watchdog_feed",
	"spi_configure",
	"spi_transfer",
	"spi_write",
	"spi_read",
	"uart_configure",
	"uart_write",
	"uart_read",
	"pio_ws2812_configure",
	"pio_ws2812_update",
] as const;

/** Registers every devicesdk_* tool on `server`, wired to the given loopback. */
export function registerTools(server: McpServer, deps: ToolDeps): void {
	const { loopback, docsIndexPath, scopes } = deps;

	/**
	 * Re-enters REST on behalf of a tool while asserting the call still matches
	 * the route declared in TOOL_ROUTES (and therefore the scope the slash
	 * route enforces).
	 */
	const rest = (
		name: ToolName,
		method: string,
		segments: string[],
		opts?: Parameters<LoopbackFn>[2],
	) => {
		assertToolRoute(name, method, segments);
		return loopback(method, segments, opts);
	};

	/** Actionable 403 body as a tool error (same shape as the REST route). */
	const scopeDenied = (required: Scope): CallToolResult => ({
		content: [
			{
				type: "text",
				text: JSON.stringify(
					{
						success: false,
						error: `This tool needs the \`${required}\` scope.`,
						code: "insufficient_scope",
						required: [required],
						granted: scopes,
						hint: scopeHint(required, scopes),
						docs: "https://docs.devicesdk.com/errors/insufficient_scope/",
					},
					null,
					2,
				),
			},
		],
		isError: true,
	});

	// --- Read-only tools -----------------------------------------------

	server.registerTool(
		"devicesdk_whoami",
		{
			title: "Who am I",
			description: scopedDescription(
				"devicesdk_whoami",
				"Show the currently-authenticated DeviceSDK user: id, email, name, plan limits, and usage.",
			),
			inputSchema: {},
			annotations: { readOnlyHint: true, title: "Who am I" },
		},
		async () =>
			toToolResult(await rest("devicesdk_whoami", "GET", ["v1", "user", "me"])),
	);

	server.registerTool(
		"devicesdk_list_projects",
		{
			title: "List projects",
			description: scopedDescription(
				"devicesdk_list_projects",
				"List every project owned by the authenticated user, paginated. Each item's " +
					"project_slug is what you pass as projectId to every other tool - id is an " +
					"internal UUID, not usable elsewhere.",
			),
			inputSchema: {
				page: z.coerce.number().int().min(1).optional(),
				per_page: z.coerce.number().int().min(1).max(100).optional(),
			},
			annotations: { readOnlyHint: true, title: "List projects" },
		},
		async ({ page, per_page }) =>
			toToolResult(
				await rest("devicesdk_list_projects", "GET", ["v1", "projects"], {
					query: { page, per_page },
				}),
			),
	);

	server.registerTool(
		"devicesdk_list_devices",
		{
			title: "List devices",
			description: scopedDescription(
				"devicesdk_list_devices",
				"List devices in a project, paginated. Each item's device_id field is the " +
					"device's slug (what you pass as deviceId to other tools) - id is an internal " +
					"UUID, not usable elsewhere.",
			),
			inputSchema: {
				projectId: projectIdParam,
				page: z.coerce.number().int().min(1).optional(),
				per_page: z.coerce.number().int().min(1).max(100).optional(),
			},
			annotations: { readOnlyHint: true, title: "List devices" },
		},
		async ({ projectId, page, per_page }) =>
			toToolResult(
				await rest(
					"devicesdk_list_devices",
					"GET",
					["v1", "projects", projectId, "devices"],
					{
						query: { page, per_page },
					},
				),
			),
	);

	server.registerTool(
		"devicesdk_device_status",
		{
			title: "Device connection status",
			description: scopedDescription(
				"devicesdk_device_status",
				"Get a device's live WebSocket connection status: connected, connected_since, " +
					"last_connected_at, and the currently deployed script version.",
			),
			inputSchema: { projectId: projectIdParam, deviceId: deviceIdParam },
			annotations: { readOnlyHint: true, title: "Device connection status" },
		},
		async ({ projectId, deviceId }) =>
			toToolResult(
				await rest("devicesdk_device_status", "GET", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"status",
				]),
			),
	);

	server.registerTool(
		"devicesdk_device_logs",
		{
			title: "Device logs",
			description: scopedDescription(
				"devicesdk_device_logs",
				"Fetch a page of persisted device logs, newest first. Optionally filter by " +
					"level and page backwards in time with the returned cursor. For live tailing, " +
					"use the watcher WebSocket (/v1/projects/:projectId/devices/:deviceId/watch) " +
					"instead - this tool is a point-in-time snapshot.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				cursor: z.string().optional(),
				limit: z.coerce.number().min(1).max(100).optional(),
				level: z.enum(["log", "info", "warn", "error", "debug"]).optional(),
			},
			annotations: { readOnlyHint: true, title: "Device logs" },
		},
		async ({ projectId, deviceId, cursor, limit, level }) =>
			toToolResult(
				await rest(
					"devicesdk_device_logs",
					"GET",
					["v1", "projects", projectId, "devices", deviceId, "logs"],
					{ query: { cursor, limit, level } },
				),
			),
	);

	server.registerTool(
		"devicesdk_device_metrics",
		{
			title: "Device usage metrics",
			description: scopedDescription(
				"devicesdk_device_metrics",
				"Get time-bucketed usage metrics (messages, bytes, commands) for a single device.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				window: windowParam,
			},
			annotations: { readOnlyHint: true, title: "Device usage metrics" },
		},
		async ({ projectId, deviceId, window }) =>
			toToolResult(
				await rest(
					"devicesdk_device_metrics",
					"GET",
					["v1", "projects", projectId, "devices", deviceId, "metrics"],
					{ query: { window } },
				),
			),
	);

	server.registerTool(
		"devicesdk_project_metrics",
		{
			title: "Project usage metrics",
			description: scopedDescription(
				"devicesdk_project_metrics",
				"Get aggregated usage metrics for every device in a project, plus project totals.",
			),
			inputSchema: { projectId: projectIdParam, window: windowParam },
			annotations: { readOnlyHint: true, title: "Project usage metrics" },
		},
		async ({ projectId, window }) =>
			toToolResult(
				await rest(
					"devicesdk_project_metrics",
					"GET",
					["v1", "projects", projectId, "metrics"],
					{
						query: { window },
					},
				),
			),
	);

	server.registerTool(
		"devicesdk_env_list",
		{
			title: "List env var keys",
			description: scopedDescription(
				"devicesdk_env_list",
				"List environment variable keys set on a project. Values are never returned by " +
					"the API (for security) - only keys and their last-updated timestamps.",
			),
			inputSchema: { projectId: projectIdParam },
			annotations: { readOnlyHint: true, title: "List env var keys" },
		},
		async ({ projectId }) =>
			toToolResult(
				await rest("devicesdk_env_list", "GET", [
					"v1",
					"projects",
					projectId,
					"env",
				]),
			),
	);

	server.registerTool(
		"devicesdk_list_script_versions",
		{
			title: "List script versions",
			description: scopedDescription(
				"devicesdk_list_script_versions",
				"List every uploaded script version for a device, newest first, flagging which " +
					"one is currently deployed (is_current).",
			),
			inputSchema: { projectId: projectIdParam, deviceId: deviceIdParam },
			annotations: { readOnlyHint: true, title: "List script versions" },
		},
		async ({ projectId, deviceId }) =>
			toToolResult(
				await rest("devicesdk_list_script_versions", "GET", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"script",
					"versions",
				]),
			),
	);

	server.registerTool(
		"devicesdk_docs_search",
		{
			title: "Search DeviceSDK docs",
			description: scopedDescription(
				"devicesdk_docs_search",
				"Full-text search over a local, offline copy of the DeviceSDK docs matching " +
					"this server's version (no internet call; results can lag the live site until " +
					"the server is updated). Returns ranked { path, url, title, snippet } rows.",
			),
			inputSchema: { query: z.string().min(1) },
			annotations: { readOnlyHint: true, title: "Search DeviceSDK docs" },
		},
		async ({ query }) => {
			// docs_search never leaves the process, so no /v1 route enforces its
			// scope for it - check `read` here explicitly.
			if (!hasScope(scopes, "read")) return scopeDenied("read");
			const result = searchDocs(query, docsIndexPath);
			return {
				content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				isError: !result.success,
			};
		},
	);

	// --- Mutating tools --------------------------------------------------

	server.registerTool(
		"devicesdk_env_set",
		{
			title: "Set env vars",
			description: scopedDescription(
				"devicesdk_env_set",
				"Set one or more environment variables on a project. Values become visible to " +
					"the device script via this.env.VARS.get(key).",
			),
			inputSchema: {
				projectId: projectIdParam,
				vars: z
					.record(z.string(), z.string())
					.describe("Map of KEY (uppercase, digits, underscores) to value."),
			},
			annotations: { title: "Set env vars" },
		},
		async ({ projectId, vars }) =>
			toToolResult(
				await rest(
					"devicesdk_env_set",
					"PUT",
					["v1", "projects", projectId, "env"],
					{
						body: { vars },
					},
				),
			),
	);

	server.registerTool(
		"devicesdk_env_delete",
		{
			title: "Delete an env var",
			description: scopedDescription(
				"devicesdk_env_delete",
				"Delete a single environment variable key from a project.",
			),
			inputSchema: {
				projectId: projectIdParam,
				// Same charset the REST endpoint enforces (ENV_VAR_KEY_REGEX in
				// @devicesdk/core); the key is a URL path segment in the loopback,
				// so anything outside it is rejected here, before it can reach
				// `new URL(...)`.
				key: z.string().regex(ENV_VAR_KEY_REGEX),
			},
			annotations: { destructiveHint: true, title: "Delete an env var" },
		},
		async ({ projectId, key }) =>
			toToolResult(
				await rest("devicesdk_env_delete", "DELETE", [
					"v1",
					"projects",
					projectId,
					"env",
					key,
				]),
			),
	);

	server.registerTool(
		"devicesdk_send_command",
		{
			title: "Send a device command",
			description: scopedDescription(
				"devicesdk_send_command",
				"Send a hardware command to a connected device and wait for its response " +
					"(GPIO, PWM, I2C, SPI, UART, display, watchdog, reboot, ...). Fails with 503 if " +
					"the device isn't currently connected, 504 if it doesn't answer in time.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				type: z
					.enum(COMMAND_TYPES)
					.describe("Command type - see the device command reference docs."),
				payload: z
					.record(z.string(), z.unknown())
					.optional()
					.describe("Command-specific payload object (max 4KB serialized)."),
			},
			annotations: { title: "Send a device command" },
		},
		async ({ projectId, deviceId, type, payload }) =>
			toToolResult(
				await rest(
					"devicesdk_send_command",
					"POST",
					["v1", "projects", projectId, "devices", deviceId, "command"],
					{ body: { type, payload: payload ?? {} } },
				),
			),
	);

	server.registerTool(
		"devicesdk_upload_script",
		{
			title: "Upload a script version",
			description: scopedDescription(
				"devicesdk_upload_script",
				"Upload a new script version for a device and deploy it immediately; this " +
					"restarts the device, which reconnects and runs the new script. `script` " +
					"must be already-bundled JavaScript (a single file, no bare imports) - build " +
					"TypeScript device projects with `devicesdk build` or the CLI deploy flow first; " +
					"this tool cannot bundle TypeScript itself. Writing a script needs only the " +
					"`write` scope, and `write` can run code on your devices - grant it only to " +
					"agents you trust with your scripts.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				script: z.string().min(1).describe("Bundled JavaScript source."),
				entrypoint: z
					.string()
					.min(1)
					.max(255)
					.describe(
						"Exported class name to instantiate (a valid JS identifier).",
					),
				message: z
					.string()
					.max(500)
					.optional()
					.describe(
						"Optional version note shown in devicesdk_list_script_versions.",
					),
			},
			annotations: { title: "Upload a script version" },
		},
		async ({ projectId, deviceId, script, entrypoint, message }) =>
			toToolResult(
				await rest(
					"devicesdk_upload_script",
					"PUT",
					["v1", "projects", projectId, "devices", deviceId, "script"],
					{ body: { script, entrypoint, message } },
				),
			),
	);

	server.registerTool(
		"devicesdk_deploy_version",
		{
			title: "Deploy a script version",
			description: scopedDescription(
				"devicesdk_deploy_version",
				"Activate a previously-uploaded script version on a device (rollback or " +
					"promote); this restarts the device with the selected version - the version " +
					"must already exist per devicesdk_list_script_versions. Deploying needs only " +
					"`write`, and `write` can run code on your devices - grant it only to agents " +
					"you trust with your scripts.",
			),
			inputSchema: {
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				// Version ids are server-minted UUIDs (crypto.randomUUID()).
				versionId: z
					.string()
					.regex(
						/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
					),
			},
			annotations: { title: "Deploy a script version" },
		},
		async ({ projectId, deviceId, versionId }) =>
			toToolResult(
				await rest("devicesdk_deploy_version", "POST", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"script",
					"versions",
					versionId,
					"deploy",
				]),
			),
	);
}
