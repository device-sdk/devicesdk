import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { logger } from "../foundation/logger";
import { hasScope, type Scope, scopeHint } from "../foundation/scopes";
import {
	type DeviceSnapshot,
	parseDeviceSnapshot,
	UNVERIFIED_DEVICE,
} from "./actionPlans";
import {
	TOOL_EXTRA_ROUTES,
	TOOL_ROUTES,
	TOOL_SCOPES,
	type ToolClass,
	type ToolName,
	toolClass,
} from "./catalog";
import {
	errorEnvelope,
	errorResult,
	type LoopbackResult,
	type McpErrorEnvelope,
	successResult,
	toolResultFromLoopback,
} from "./errors";
import type {
	PlanConsumeFailure,
	PlanScope,
	PlanTokenStore,
} from "./planTokens";
import type { ToolRateLimiter } from "./rateLimit";
import type { SimulationPolicy } from "./simulationPolicy";

/**
 * Shared plumbing for every devicesdk_* tool: the in-process loopback into the
 * REST API, the one error-envelope mapping, the per-credential rate limit and
 * the device snapshot used by the action plans.
 *
 * Tools never talk to the database directly; they wrap the existing REST API
 * so validation, limits, and response shapes stay in exactly one place.
 */

/**
 * Re-enters the Hono app for a given method/path as the same authenticated
 * user that called /mcp - see `route.ts` for how this is constructed.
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
	/** Per-credential, per-class budget (see rateLimit.ts). */
	consumeRateLimit: ToolRateLimiter;
	/** Stable credential identity (`token:<id>` / `user:<id>`), for fairness. */
	identity: string;
	/** Authenticated user id; plan tokens are bound to it as well as the credential. */
	userId: string;
	/** Server-stored, single-use dry_run/confirm plan tokens (plans/025). */
	planTokens: PlanTokenStore;
	/** Resolved execution policy for devicesdk_simulate. */
	simulate: SimulationPolicy;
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
export const slugRegex = /^[a-z][a-z0-9-]{0,35}$/;
export const projectIdParam = z
	.string()
	.regex(slugRegex)
	.describe(
		"Project slug (the project_slug field from devicesdk_list_projects - not the id UUID).",
	);
export const deviceIdParam = z
	.string()
	.regex(slugRegex)
	.describe(
		"Device slug (the device_id field from devicesdk_list_devices - not the id UUID).",
	);
export const planTokenParam = z
	.string()
	.min(1)
	.max(512)
	.optional()
	.describe(
		"Opaque plan_token returned by dry_run (or by a plan call without confirm). Required with confirm: true; single-use, expires in 5 minutes, and is bound to this credential, tool, arguments and the state the plan was built from.",
	);
export const windowParam = z
	.enum(["1h", "12h", "7d"])
	.optional()
	.describe("Metrics time window. Defaults to 1h.");

/** Every method+path a tool is allowed to call (primary + declared extras). */
function allowedRoutes(name: ToolName): { method: string; path: string }[] {
	const route = TOOL_ROUTES[name];
	const primary = "local" in route ? [] : [route];
	const extras =
		TOOL_EXTRA_ROUTES[name as keyof typeof TOOL_EXTRA_ROUTES] ?? [];
	return [
		...primary,
		...extras.map((extra) => ({ method: extra.method, path: extra.path })),
	];
}

/** Shape check: the concrete segments must match one of the declared routes. */
function assertToolRoute(
	name: ToolName,
	method: string,
	segments: string[],
): void {
	const routes = allowedRoutes(name);
	if (routes.length === 0) {
		throw new Error(`Tool ${name} is local and must not re-enter REST`);
	}
	const matches = routes.some((route) => {
		const expected = route.path.split("/").filter(Boolean);
		return (
			route.method === method &&
			expected.length === segments.length &&
			expected.every(
				(segment, index) =>
					segment.startsWith(":") || segment === segments[index],
			)
		);
	});
	if (!matches) {
		const declared = routes
			.map((route) => `${route.method} ${route.path}`)
			.join(" or ");
		throw new Error(
			`Tool ${name} re-entered ${method} /${segments.join("/")} but declares ${declared}`,
		);
	}
}

/**
 * Why a device snapshot is (not) available. Plans surface this so "the device
 * does not exist" is not confused with "this token cannot see it".
 */
export type DeviceLookup = "ok" | "forbidden" | "not_found" | "unavailable";

export interface DeviceSnapshotLookup {
	snapshot: DeviceSnapshot;
	lookup: DeviceLookup;
}

export interface ToolHelpers {
	/**
	 * Re-enters REST on behalf of a tool while asserting the call still matches
	 * the route declared in TOOL_ROUTES (and therefore the scope the slash
	 * route enforces).
	 */
	rest: (
		name: ToolName,
		method: string,
		segments: string[],
		opts?: Parameters<LoopbackFn>[2],
	) => Promise<LoopbackResult>;
	/**
	 * Loopback call + envelope mapping. Passing the segments lets a 404 from a
	 * UUID-shaped id be reported as `invalid_slug` instead of a vague
	 * `not_found` (see errors.ts).
	 */
	call: (
		name: ToolName,
		method: string,
		segments: string[],
		opts?: Parameters<LoopbackFn>[2],
		/** Optional success-body transform (e.g. attach flash instructions). */
		transform?: (body: Record<string, unknown>) => Record<string, unknown>,
	) => Promise<CallToolResult>;
	/**
	 * Wraps a handler: applies the tool class's rate limit first, then turns an
	 * unexpected throw into the standard envelope instead of the SDK's
	 * plain-text fallback (agents switch on `code`).
	 */
	guarded: <T>(
		name: ToolName,
		handler: (args: T) => Promise<CallToolResult>,
	) => (args: T) => Promise<CallToolResult>;
	/**
	 * Extra scope check for an argument-dependent branch (a `delete` action on
	 * a tool whose declared scope is `write`). Returns the refusal envelope, or
	 * null when the credential has it.
	 */
	denyUnlessScope: (required: Scope) => CallToolResult | null;
	/**
	 * Device status for plan validation. Never throws: a missing `read` scope,
	 * a missing device and a backend failure all come back as a `lookup`
	 * reason, so the caller can say which one it is instead of guessing.
	 */
	fetchDeviceSnapshot: (
		projectId: string,
		deviceId: string,
	) => Promise<DeviceSnapshotLookup>;
	/**
	 * Issues an opaque plan token for a dry_run/missing-confirm plan, bound to
	 * the current user/credential, tool, canonical arguments and state hash.
	 */
	issuePlanToken: (
		tool: ToolName,
		args: unknown,
		state: unknown,
	) => Promise<string>;
	/**
	 * Verifies and atomically consumes a plan token for an execution with
	 * `confirm: true`. Returns the refusal envelope, or null when it matched.
	 */
	requirePlanToken: (
		tool: ToolName,
		args: unknown,
		state: unknown,
		planToken: string | undefined,
	) => Promise<CallToolResult | null>;
}

function planFailureEnvelope(
	failure: PlanConsumeFailure,
	tool: ToolName,
): McpErrorEnvelope {
	const base = { tool, reason: failure };
	switch (failure) {
		case "missing":
			return errorEnvelope("plan_token_required", {
				message:
					"confirm: true requires the plan_token returned by dry_run (or by a plan call without confirm).",
				details: base,
			});
		case "invalid":
			return errorEnvelope("plan_token_invalid", {
				message: "The plan_token is unknown or malformed.",
				details: base,
			});
		case "binding_mismatch":
			return errorEnvelope("plan_token_invalid", {
				message:
					"This plan_token was issued to a different user or credential. Use the same credential that ran dry_run.",
				details: base,
			});
		case "expired":
			return errorEnvelope("plan_token_expired", {
				message:
					"The plan_token has expired. Plan tokens are valid for 5 minutes.",
				details: base,
			});
		case "used":
			return errorEnvelope("plan_token_used", {
				message: "The plan_token was already used. Plan tokens are single-use.",
				details: base,
			});
		case "tool_mismatch":
			return errorEnvelope("plan_mismatch", {
				message: `This plan_token belongs to a different tool, not ${tool}.`,
				details: base,
			});
		case "args_mismatch":
			return errorEnvelope("plan_mismatch", {
				message:
					"The confirmed arguments differ from the plan that was approved (dry_run).",
				details: base,
			});
		case "state_changed":
			return errorEnvelope("plan_state_changed", {
				message:
					"The target state changed after the plan was made. Run dry_run again and review the updated plan.",
				details: base,
			});
	}
}

export function createToolHelpers(deps: ToolDeps): ToolHelpers {
	const { loopback, scopes, consumeRateLimit } = deps;

	const rest: ToolHelpers["rest"] = (name, method, segments, opts) => {
		assertToolRoute(name, method, segments);
		return loopback(method, segments, opts);
	};

	const call: ToolHelpers["call"] = async (
		name,
		method,
		segments,
		opts,
		transform,
	) => {
		const result = await rest(name, method, segments, opts);
		if (
			transform &&
			result.status >= 200 &&
			result.status < 300 &&
			result.body &&
			typeof result.body === "object" &&
			(result.body as { success?: unknown }).success === true
		) {
			return successResult(transform(result.body as Record<string, unknown>));
		}
		return toolResultFromLoopback(result, segments);
	};

	// The REST route a tool re-enters enforces the same scope, but plans,
	// dry runs and local tools answer without reaching it. Checking here keeps
	// one rule for both paths: no scope, no plan either (a plan reveals device
	// state and, for send_command, what a confirm would do).
	const scopeDenied = (name: ToolName): CallToolResult => {
		const required = TOOL_SCOPES[name];
		return errorResult(
			errorEnvelope("insufficient_scope", {
				message: `This tool needs the \`${required}\` scope.`,
				hint: scopeHint(required, scopes),
				details: { required: [required], granted: scopes },
			}),
		);
	};

	const denyUnlessScope = (required: Scope): CallToolResult | null => {
		if (hasScope(scopes, required)) return null;
		return errorResult(
			errorEnvelope("insufficient_scope", {
				message: `This action needs the \`${required}\` scope.`,
				hint: scopeHint(required, scopes),
				details: { required: [required], granted: scopes },
			}),
		);
	};

	const rateLimited = (bucket: ToolClass, retryAfter: number): CallToolResult =>
		errorResult(
			errorEnvelope("rate_limited", {
				message: `Rate limit exceeded for ${bucket} tools on this token.`,
				details: { bucket, retry_after_seconds: retryAfter },
			}),
		);

	const guarded: ToolHelpers["guarded"] = (name, handler) => async (args) => {
		if (!hasScope(scopes, TOOL_SCOPES[name])) {
			return scopeDenied(name);
		}
		const bucket = toolClass(name);
		const decision = consumeRateLimit(bucket);
		if (!decision.ok) {
			return rateLimited(bucket, decision.retryAfterSeconds);
		}
		try {
			return await handler(args);
		} catch (error) {
			// The thrown message can carry paths or internals: log it, never
			// echo it. Agents switch on `code`; the tool name is the only detail.
			logger.error(error as Error, "MCP tool failed unexpectedly", {
				tool: name,
			});
			return errorResult(
				errorEnvelope("internal_error", {
					message: "The tool failed unexpectedly.",
					details: { tool: name },
				}),
			);
		}
	};

	const fetchDeviceSnapshot: ToolHelpers["fetchDeviceSnapshot"] = async (
		projectId,
		deviceId,
	) => {
		if (!hasScope(scopes, "read")) {
			return { snapshot: UNVERIFIED_DEVICE, lookup: "forbidden" };
		}
		try {
			const result = await rest("devicesdk_device_status", "GET", [
				"v1",
				"projects",
				projectId,
				"devices",
				deviceId,
				"status",
			]);
			if (result.status === 200) {
				return {
					snapshot: parseDeviceSnapshot(result.body),
					lookup: "ok",
				};
			}
			if (result.status === 403) {
				return { snapshot: UNVERIFIED_DEVICE, lookup: "forbidden" };
			}
			if (result.status === 404) {
				return { snapshot: UNVERIFIED_DEVICE, lookup: "not_found" };
			}
			return { snapshot: UNVERIFIED_DEVICE, lookup: "unavailable" };
		} catch {
			return { snapshot: UNVERIFIED_DEVICE, lookup: "unavailable" };
		}
	};

	const scope: PlanScope = { userId: deps.userId, credential: deps.identity };

	const issuePlanToken: ToolHelpers["issuePlanToken"] = (tool, args, state) =>
		deps.planTokens.issue(scope, { tool, args, state });

	const requirePlanToken: ToolHelpers["requirePlanToken"] = async (
		tool,
		args,
		state,
		planToken,
	) => {
		const result = await deps.planTokens.consume(
			scope,
			{ tool, args, state },
			planToken,
		);
		if (result.ok) return null;
		return errorResult(planFailureEnvelope(result.reason, tool));
	};

	return {
		rest,
		call,
		guarded,
		denyUnlessScope,
		fetchDeviceSnapshot,
		issuePlanToken,
		requirePlanToken,
	};
}
