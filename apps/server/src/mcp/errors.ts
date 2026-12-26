import type { CallToolResult } from "@modelcontextprotocol/server";

/**
 * The single MCP error envelope (plans/016 F2.1).
 *
 * Every tool answers with the same shape: a successful call puts the REST body
 * in `structuredContent` (`{ success: true, result }`), a failed call puts
 * `{ success: false, error: McpErrorEnvelope }` there and sets `isError: true`.
 * `content[0].text` is always the JSON of `structuredContent`, so text-only
 * clients and structured clients see exactly the same thing.
 *
 * Codes are stable identifiers meant for `===` comparisons; the mapping from
 * REST status/body to a code lives in `errorFromRest` below and is covered by
 * `tests/unit/mcp-errors.test.ts`. Every code links to a docs page under
 * https://docs.devicesdk.com (see apps/docs/src/content/docs/errors/).
 */
export const MCP_ERROR_CODES = [
	"invalid_request",
	"invalid_slug",
	"not_found",
	"anchor_not_found",
	"conflict",
	"token_invalid",
	"token_scope_missing",
	"insufficient_scope",
	"device_offline",
	"device_timeout",
	"unavailable",
	"handshake_incomplete",
	"firmware_too_old",
	"command_not_supported",
	"script_error",
	"action_timeout",
	"simulation_disabled",
	"simulation_inline_disabled",
	"simulation_timeout",
	"simulation_failed",
	"rate_limited",
	"docs_index_missing",
	"missing_query",
	"plan_token_required",
	"plan_token_invalid",
	"plan_token_expired",
	"plan_token_used",
	"plan_mismatch",
	"plan_state_changed",
	"internal_error",
] as const;

export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];

const SITE = "https://docs.devicesdk.com";

interface ErrorSpec {
	/** Whether retrying the same call can succeed without changing anything. */
	retryable: boolean;
	/** Docs page for this code (MCP-specific pages live on /mcp/). */
	docs: string;
	/** Default hint when the REST body did not carry a better one. */
	hint: string;
}

const ERROR_SPECS: Record<McpErrorCode, ErrorSpec> = {
	invalid_request: {
		retryable: false,
		docs: `${SITE}/errors/invalid_request/`,
		hint: "The API rejected these arguments. Compare them with the tool's input schema, fix the values and retry.",
	},
	invalid_slug: {
		retryable: false,
		docs: `${SITE}/errors/invalid_slug/`,
		hint: "projectId and deviceId take slugs, not UUIDs: use project_slug from devicesdk_list_projects and device_id from devicesdk_list_devices.",
	},
	not_found: {
		retryable: false,
		docs: `${SITE}/errors/not_found/`,
		hint: "Nothing matched. Confirm the slug (not the internal id UUID) and that the project/device exists: call devicesdk_list_projects or devicesdk_list_devices first.",
	},
	anchor_not_found: {
		retryable: false,
		docs: `${SITE}/errors/anchor_not_found/`,
		hint: "That heading anchor does not exist on the page. Use an anchor from devicesdk_docs_search, or read the whole page by omitting `anchor`.",
	},
	conflict: {
		retryable: false,
		docs: `${SITE}/errors/conflict/`,
		hint: "The message has the reason: it already exists, it changed, or something is still running. Read the current state (list/status) before you decide to repeat the call.",
	},
	token_invalid: {
		retryable: false,
		docs: `${SITE}/errors/invalid_token/`,
		hint: "The credential expired or was revoked. Create a new token on the dashboard's API Tokens page (or run `devicesdk login`) and update the MCP client configuration.",
	},
	token_scope_missing: {
		retryable: false,
		docs: `${SITE}/errors/token_scope_missing/`,
		hint: "This credential predates token scopes and no longer works. Mint a new API token with explicit scopes.",
	},
	insufficient_scope: {
		retryable: false,
		docs: `${SITE}/errors/insufficient_scope/`,
		hint: "The token is valid but lacks the scope this action needs. Prefer a token scoped to the task over an admin token.",
	},
	device_offline: {
		retryable: true,
		docs: `${SITE}/errors/device_offline/`,
		hint: "The device is not connected right now. Check its power/network, confirm with devicesdk_device_status and retry once it reconnects.",
	},
	device_timeout: {
		retryable: true,
		docs: `${SITE}/errors/device_timeout/`,
		hint: "The device is connected but did not answer within 5 seconds. Check devicesdk_device_logs for a stuck script or blocked loop, then retry.",
	},
	unavailable: {
		retryable: true,
		docs: `${SITE}/errors/unavailable/`,
		hint: "The server could not complete the request right now (temporary backend or device-service failure). Retry shortly; if it persists, check the server log.",
	},
	handshake_incomplete: {
		retryable: true,
		docs: `${SITE}/errors/handshake_incomplete/`,
		hint: "The device socket opened but the firmware never announced its capabilities. Wait for it to reconnect; if it never does, reflash it with the current firmware release.",
	},
	firmware_too_old: {
		retryable: false,
		docs: `${SITE}/errors/firmware_too_old/`,
		hint: "Reflash the device with the current firmware release (`devicesdk flash <device>`); this firmware predates the capabilities handshake.",
	},
	command_not_supported: {
		retryable: false,
		docs: `${SITE}/errors/command_not_supported/`,
		hint: "The connected firmware does not implement this command. Reflash the device with a release that supports it, or use a command it announced.",
	},
	script_error: {
		retryable: false,
		docs: `${SITE}/errors/script_error/`,
		hint: "The method of the device script threw, or returned a value that is not JSON. Read the message, fix the script and deploy it again; devicesdk_device_logs has the line.",
	},
	action_timeout: {
		retryable: false,
		docs: `${SITE}/errors/action_timeout/`,
		hint: "The method did not finish in 30 seconds and may still be running, so calling it again can repeat its effect. Check devicesdk_device_logs first.",
	},
	simulation_disabled: {
		retryable: false,
		docs: `${SITE}/errors/simulation_disabled/`,
		hint: "The operator disabled simulation with SIMULATE_SANDBOX=off. Use the CLI's `devicesdk test`/harness locally, or ask the operator to enable it.",
	},
	simulation_inline_disabled: {
		retryable: false,
		docs: `${SITE}/errors/simulation_inline_disabled/`,
		hint: "This server cannot sandbox inline code. Omit `script` to simulate the device's deployed version, install bubblewrap with user namespaces, or have the operator set SIMULATE_SANDBOX=unsafe (discouraged).",
	},
	simulation_timeout: {
		retryable: true,
		docs: `${SITE}/errors/simulation_timeout/`,
		hint: "The isolated simulation hit its hard timeout and was killed. Look for a synchronous loop or a long await in the script, reduce the steps, or raise timeoutMs (max 15000).",
	},
	simulation_failed: {
		retryable: true,
		docs: `${SITE}/errors/simulation_failed/`,
		hint: "The simulation process could not complete (startup, crash or oversized output). Retry once; if it persists, simplify the script and check its top-level code.",
	},
	rate_limited: {
		retryable: true,
		docs: `${SITE}/errors/rate_limited/`,
		hint: "Wait the number of seconds in details.retry_after_seconds (also sent as the Retry-After header) before retrying. Limits are per token and per tool class.",
	},
	docs_index_missing: {
		retryable: false,
		docs: `${SITE}/errors/docs_index_missing/`,
		hint: "The server has no docs index. Run the server build (`pnpm build` or `bun run scripts/build-docs-index.ts` in apps/server) or set DOCS_INDEX_PATH, then restart the server.",
	},
	missing_query: {
		retryable: false,
		docs: `${SITE}/errors/missing_query/`,
		hint: "Pass a non-empty search query.",
	},
	plan_token_required: {
		retryable: false,
		docs: `${SITE}/errors/plan_token_required/`,
		hint: "Call the tool with dry_run: true (or without confirm) first, show the returned plan to the user, then repeat the call with confirm: true and the plan_token from that plan.",
	},
	plan_token_invalid: {
		retryable: false,
		docs: `${SITE}/errors/plan_token_invalid/`,
		hint: "The plan token is unknown, tampered, or was issued to another user, credential or tool. Call dry_run: true again with the same credential to get a fresh plan_token.",
	},
	plan_token_expired: {
		retryable: false,
		docs: `${SITE}/errors/plan_token_expired/`,
		hint: "Plan tokens expire after 5 minutes. Call dry_run: true again, show the fresh plan to the user and confirm with the new plan_token.",
	},
	plan_token_used: {
		retryable: false,
		docs: `${SITE}/errors/plan_token_used/`,
		hint: "Plan tokens are single-use. Call dry_run: true again to review a fresh plan before executing again.",
	},
	plan_mismatch: {
		retryable: false,
		docs: `${SITE}/errors/plan_mismatch/`,
		hint: "The confirm call's tool or arguments differ from the approved plan. Repeat the call with exactly the dry_run arguments, or run dry_run again for the new arguments and ask the user to approve that plan.",
	},
	plan_state_changed: {
		retryable: false,
		docs: `${SITE}/errors/plan_state_changed/`,
		hint: "The target state changed after the plan was made (for example a deploy, upload, rename or connection change). Run dry_run: true again and show the updated plan before confirming.",
	},
	internal_error: {
		retryable: false,
		docs: `${SITE}/errors/internal_error/`,
		hint: "This is a server-side failure. Check the server log; if it persists, report it at https://github.com/device-sdk/devicesdk/issues.",
	},
};

export interface McpErrorEnvelope {
	code: McpErrorCode;
	message: string;
	hint: string;
	docs: string;
	retryable: boolean;
	details?: Record<string, unknown>;
}

export function isMcpErrorCode(value: unknown): value is McpErrorCode {
	return (
		typeof value === "string" &&
		(MCP_ERROR_CODES as readonly string[]).includes(value)
	);
}

/** Builds an envelope, filling in the docs link, retryability and hint. */
export function errorEnvelope(
	code: McpErrorCode,
	options: {
		message: string;
		/** Overrides the code's default hint (e.g. the REST route's own hint). */
		hint?: string;
		details?: Record<string, unknown>;
	},
): McpErrorEnvelope {
	const spec = ERROR_SPECS[code];
	return {
		code,
		message: options.message,
		hint: options.hint?.trim() || spec.hint,
		docs: spec.docs,
		retryable: spec.retryable,
		...(options.details ? { details: options.details } : {}),
	};
}

/** Result of an in-process loopback call against the REST API. */
export interface LoopbackResult {
	status: number;
	/** Parsed JSON body, or undefined if the response wasn't JSON. */
	body: unknown;
	/** Response headers (lowercased), used for Retry-After and friends. */
	headers?: Record<string, string>;
}

/** The subset of a REST error body the mapper understands. */
interface RestErrorBody {
	success?: boolean;
	error?: unknown;
	code?: unknown;
	hint?: unknown;
	errors?: unknown;
	warnings?: unknown;
	required?: unknown;
	granted?: unknown;
}

const UUID_LOOKING =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when a path segment is shaped like an internal id instead of a slug. */
export function isUuidLike(value: string): boolean {
	return UUID_LOOKING.test(value);
}

/**
 * Finds a UUID-shaped segment that sits where a project or device *slug*
 * belongs (`/v1/projects/<projectId>/...`, `.../devices/<deviceId>/...`).
 * Version ids are UUIDs by design (`.../versions/<versionId>/deploy`) and an
 * env key sits under `/env/`, so neither is ever reported as an invalid slug.
 */
export function invalidSlugSegment(
	segments: readonly string[],
): string | undefined {
	for (let i = 1; i < segments.length; i++) {
		const previous = segments[i - 1];
		if (previous !== "projects" && previous !== "devices") continue;
		const value = segments[i];
		if (value && isUuidLike(value)) return value;
	}
	return undefined;
}

/** Cap on unstable detail entries and their size (rest bodies are untrusted). */
const MAX_DETAIL_ENTRIES = 5;
const MAX_DETAIL_CHARS = 300;

function cappedDetail(value: unknown): unknown {
	if (typeof value === "string") {
		return value.length > MAX_DETAIL_CHARS
			? `${value.slice(0, MAX_DETAIL_CHARS)}...`
			: value;
	}
	if (value && typeof value === "object") {
		try {
			const serialized = JSON.stringify(value);
			if (serialized.length <= MAX_DETAIL_CHARS) return value;
			return `${serialized.slice(0, MAX_DETAIL_CHARS)}...`;
		} catch {
			return "[unserializable]";
		}
	}
	return value;
}

/**
 * One detail entry: objects keep their shape (so `errors[].message` stays a
 * field) with each string value capped; anything else is capped as a whole.
 */
function cappedEntry(value: unknown): unknown {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		const out: Record<string, unknown> = {};
		for (const [key, inner] of Object.entries(
			value as Record<string, unknown>,
		)) {
			out[key] =
				typeof inner === "string" ? cappedDetail(inner) : cappedDetail(inner);
		}
		return out;
	}
	return cappedDetail(value);
}

/** Copies at most MAX_DETAIL_ENTRIES entries of a REST details array. */
function cappedDetails(value: unknown): unknown[] | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	return value.slice(0, MAX_DETAIL_ENTRIES).map(cappedEntry);
}

/** REST codes whose status alone would give the agent the wrong advice. */
const REST_CODE_ALIASES: Partial<Record<string, McpErrorCode>> = {
	result_not_serializable: "script_error",
	// 409, but retrying does not help.
	no_deployed_script: "invalid_request",
	alerts_disabled: "invalid_request",
};

/**
 * Maps a failed REST response onto the MCP envelope. Stable codes are
 * preferred over status heuristics: when the REST body already carries a code
 * this platform knows (`insufficient_scope`, `command_not_supported`,
 * `handshake_incomplete`, ...), it is preserved so agents can switch on it.
 *
 * `segments` are the loopback path segments of the call; when a 404 came from
 * a UUID-shaped projectId/deviceId the result is `invalid_slug`, because that
 * is the actual mistake (the tool descriptions ask for slugs).
 */
export function errorFromRest(
	result: LoopbackResult,
	segments: readonly string[] = [],
): McpErrorEnvelope {
	const body =
		result.body && typeof result.body === "object"
			? (result.body as RestErrorBody)
			: {};
	const restCode = typeof body.code === "string" ? body.code : undefined;
	const restMessage =
		typeof body.error === "string" && body.error.length > 0
			? body.error
			: undefined;
	const restHint = typeof body.hint === "string" ? body.hint : undefined;

	const details: Record<string, unknown> = { status: result.status };
	if (restCode) details.rest_code = restCode;
	if (body.required !== undefined) details.required = body.required;
	if (body.granted !== undefined) details.granted = body.granted;
	// Script-validation detail is useful, but the body is untrusted input: cap
	// the number of entries and the size of each one before echoing it back.
	const errors = cappedDetails(body.errors);
	if (errors) details.errors = errors;
	const warnings = cappedDetails(body.warnings);
	if (warnings) details.warnings = warnings;

	// A known REST code wins outright: it is more specific than the status.
	const known = restCode && (REST_CODE_ALIASES[restCode] ?? restCode);
	if (known && isMcpErrorCode(known)) {
		return errorEnvelope(known, {
			message: restMessage ?? `The request failed (HTTP ${result.status}).`,
			hint: restHint,
			details,
		});
	}

	if (result.status === 429) {
		const retryAfter = Number(result.headers?.["retry-after"]);
		if (Number.isFinite(retryAfter) && retryAfter > 0) {
			details.retry_after_seconds = Math.ceil(retryAfter);
		}
		return errorEnvelope("rate_limited", {
			message: restMessage ?? "Rate limit exceeded. Try again shortly.",
			hint: restHint,
			details,
		});
	}

	switch (result.status) {
		case 400:
			return errorEnvelope("invalid_request", {
				message: restMessage ?? "The request was rejected as invalid.",
				hint: restHint,
				details,
			});
		case 401:
			return errorEnvelope("token_invalid", {
				message:
					restMessage ??
					"The credential is invalid or expired. Mint a new token and retry.",
				hint: restHint,
				details,
			});
		case 403:
			// Unknown 403s (route scope undeclared, device token abuse) keep the
			// server's own message; the code still tells the agent to fix scopes.
			return errorEnvelope("insufficient_scope", {
				message: restMessage ?? "This credential may not perform that action.",
				hint: restHint,
				details,
			});
		case 404: {
			const uuidSegment = invalidSlugSegment(segments);
			if (uuidSegment) {
				return errorEnvelope("invalid_slug", {
					message: `${restMessage ?? "Nothing matched"} (received what looks like an internal id where a slug belongs: ${uuidSegment})`,
					details,
				});
			}
			return errorEnvelope("not_found", {
				message: restMessage ?? "Nothing matched that request.",
				hint: restHint,
				details,
			});
		}
		case 409:
			return errorEnvelope("conflict", {
				message: restMessage ?? "The request does not fit the current state.",
				hint: restHint,
				details,
			});
		case 503:
			// Only a device-specific 503 (the route sets `device_offline` or the
			// session sets `handshake_incomplete`) is reported as such. A bare
			// 503 is a backend/device-service failure: retryable, but not a
			// statement about the device the caller named.
			if (
				restCode === "device_offline" ||
				restCode === "device_not_connected"
			) {
				return errorEnvelope("device_offline", {
					message: restMessage ?? "The device is not connected.",
					hint: restHint,
					details,
				});
			}
			if (restCode === "firmware_too_old") {
				return errorEnvelope("firmware_too_old", {
					message: restMessage ?? "The firmware of the device is too old.",
					hint: restHint,
					details,
				});
			}
			if (restCode === "handshake_incomplete") {
				return errorEnvelope("handshake_incomplete", {
					message: restMessage ?? "The firmware handshake is incomplete.",
					hint: restHint,
					details,
				});
			}
			// A 5xx body is operator-facing: keep the default actionable hint
			// instead of echoing whatever the failing service wrote.
			return errorEnvelope("unavailable", {
				message:
					"The server could not reach the device service. Nothing was confirmed.",
				details: { status: result.status },
			});
		case 504:
			return errorEnvelope("device_timeout", {
				message: restMessage ?? "The device did not answer in time.",
				hint: restHint,
				details,
			});
		default:
			// 5xx bodies are operator-facing: never echo them to an agent (they
			// can contain paths, SQL or filesystem detail). The server log has
			// the real error; the envelope stays generic.
			return errorEnvelope("internal_error", {
				message: "The server failed to process this request.",
				details: {
					status: result.status,
					...(restCode ? { rest_code: restCode } : {}),
				},
			});
	}
}

/**
 * Converts a loopback response into a tool result: 2xx + `success: true` is a
 * success, everything else (including a 2xx with an unexpected envelope) is
 * mapped by `errorFromRest`. Every tool goes through this one function, so
 * `isError` and the envelope cannot drift between tools.
 */
export function toolResultFromLoopback(
	result: LoopbackResult,
	segments: readonly string[] = [],
): CallToolResult {
	const body = result.body;
	if (
		result.status >= 200 &&
		result.status < 300 &&
		body !== null &&
		typeof body === "object" &&
		(body as { success?: unknown }).success === true
	) {
		return successResult(body);
	}
	return errorResult(errorFromRest(result, segments));
}

/** Successful tool result: REST body in structuredContent + JSON text. */
export function successResult(body: unknown): CallToolResult {
	if (!body || typeof body !== "object") {
		return errorResult(
			errorEnvelope("internal_error", {
				message: "The server returned an empty or non-JSON response.",
			}),
		);
	}
	const structuredContent = body as Record<string, unknown>;
	return {
		content: [
			{ type: "text", text: JSON.stringify(structuredContent, null, 2) },
		],
		structuredContent,
		isError: false,
	};
}

/** Failed tool result: envelope in structuredContent + JSON text. */
export function errorResult(error: McpErrorEnvelope): CallToolResult {
	const structuredContent = { success: false, error };
	return {
		content: [
			{ type: "text", text: JSON.stringify(structuredContent, null, 2) },
		],
		structuredContent,
		isError: true,
	};
}
