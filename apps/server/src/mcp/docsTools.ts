import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { hasScope, type Scope, scopeHint } from "../foundation/scopes";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import type { DocsReadResult, DocsSearchResult } from "./docsSearch";
import {
	DEFAULT_SEARCH_LIMIT,
	getDocsIndexMap,
	MAX_DOC_PARAM_CHARS,
	MAX_QUERY_CHARS,
	MAX_SEARCH_LIMIT,
	MAX_SEARCH_OFFSET,
	readDoc,
	recordZeroResultQuery,
	searchDocs,
} from "./docsSearch";
import {
	errorEnvelope,
	errorResult,
	isMcpErrorCode,
	successResult,
} from "./errors";
import type { ToolRateLimiter } from "./rateLimit";

/**
 * Docs tools/resources live in their own module (plans/016 F2.5) so the rest
 * of mcp/tools.ts stays focused on the REST-backed device/project tools and
 * the two files can evolve independently. The scope/route tables are exported
 * here and merged into TOOL_SCOPES / TOOL_ROUTES in tools.ts.
 */
export const DOCS_TOOL_SCOPES = {
	devicesdk_docs_search: "read",
	devicesdk_docs_read: "read",
} as const satisfies Record<string, Scope>;

/**
 * Scope sentence derived from this module's own table (which catalog.ts merges
 * into TOOL_SCOPES). Kept local on purpose: docsTools must not import the
 * catalogue at runtime, or catalog.ts (which imports these tables) would hit
 * their temporal dead zone on module init.
 */
function docsDescription(
	name: keyof typeof DOCS_TOOL_SCOPES,
	text: string,
): string {
	return `${text} Requires the \`${DOCS_TOOL_SCOPES[name]}\` token scope.`;
}

/** Docs tools read the local index and never re-enter REST. */
export const DOCS_TOOL_ROUTES = {
	devicesdk_docs_search: { local: true },
	devicesdk_docs_read: { local: true },
} as const;

export interface DocsToolDeps {
	/** Path to the build-time SQLite FTS5 docs index (see ../config.ts). */
	docsIndexPath: string;
	/** Scopes of the credential that authenticated the /mcp request. */
	scopes: readonly Scope[];
	/** Per-credential budget; docs tools spend the `read` bucket like the rest. */
	consumeRateLimit: ToolRateLimiter;
}

/**
 * Docs tools answer with the same envelope as every other tool (F2.1): the
 * docs result on success, `{success: false, error: {code, ...}}` on failure.
 * Their codes (docs_index_missing, missing_query, not_found,
 * anchor_not_found) are already stable, so they map straight through.
 */
function docsToolResult(
	result: DocsSearchResult | DocsReadResult,
): CallToolResult {
	if (result.success) return successResult(result);
	const code = isMcpErrorCode(result.code) ? result.code : "internal_error";
	const details =
		"suggestions" in result && Array.isArray(result.suggestions)
			? { suggestions: result.suggestions }
			: undefined;
	return errorResult(
		errorEnvelope(code, {
			message: result.message || result.error,
			hint: result.hint,
			details,
		}),
	);
}

function scopeDenied(
	required: Scope,
	scopes: readonly Scope[],
): CallToolResult {
	return errorResult(
		errorEnvelope("insufficient_scope", {
			message: `This tool needs the \`${required}\` scope.`,
			hint: scopeHint(required, scopes),
			details: { required: [required], granted: scopes },
		}),
	);
}

function requireReadScope(scopes: readonly Scope[], uri?: URL): void {
	if (hasScope(scopes, "read")) return;
	throw new McpError(
		ErrorCode.InvalidParams,
		`Reading DeviceSDK docs needs the \`read\` scope (${scopeHint("read", scopes)}).` +
			(uri ? ` Requested ${uri.href}.` : ""),
	);
}

/**
 * Registers devicesdk_docs_search / devicesdk_docs_read and the
 * devicesdk://docs resources on the MCP server.
 */
export function registerDocsTools(server: McpServer, deps: DocsToolDeps): void {
	const { docsIndexPath, scopes, consumeRateLimit } = deps;

	/**
	 * Docs tools are local, so they do not pass through the REST-backed
	 * `guarded` helper - but they must still spend the same `read` budget or an
	 * agent could hammer the index without limit.
	 */
	const rateLimited = (): CallToolResult | null => {
		const decision = consumeRateLimit("read");
		if (decision.ok) return null;
		return errorResult(
			errorEnvelope("rate_limited", {
				message: "Rate limit exceeded for read tools on this token.",
				details: {
					bucket: "read",
					retry_after_seconds: decision.retryAfterSeconds,
				},
			}),
		);
	};

	server.registerTool(
		"devicesdk_docs_search",
		{
			title: "Search DeviceSDK docs",
			description: docsDescription(
				"devicesdk_docs_search",
				"Full-text search over a local, offline copy of the DeviceSDK docs matching this " +
					"server's version (no internet call; results can lag the live site until the server " +
					"is updated). Returns ranked doc sections - not whole pages - with path, anchor, " +
					"heading, snippet and score. Use devicesdk_docs_read to read the best section. " +
					"`limit` is 1-20 (default 8); paginate with `offset`.",
			),
			inputSchema: {
				query: z
					.string()
					.min(1)
					.max(MAX_QUERY_CHARS)
					.describe(
						`Keywords or an identifier (max ${MAX_QUERY_CHARS} characters), e.g. "set gpio pin high", "device_id", "i2c scan".`,
					),
				limit: z.coerce
					.number()
					.int()
					.min(1)
					.max(MAX_SEARCH_LIMIT)
					.optional()
					.describe(
						`Sections per page (1-${MAX_SEARCH_LIMIT}). Default ${DEFAULT_SEARCH_LIMIT}.`,
					),
				offset: z.coerce
					.number()
					.int()
					.min(0)
					.max(MAX_SEARCH_OFFSET)
					.optional()
					.describe(
						`Sections to skip, for simple pagination (max ${MAX_SEARCH_OFFSET}). Default 0.`,
					),
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_docs_search,
			annotations: TOOL_ANNOTATIONS.devicesdk_docs_search,
		},
		async ({ query, limit, offset }) => {
			// docs_search never leaves the process, so no /v1 route enforces its
			// scope for it - check `read` here explicitly.
			if (!hasScope(scopes, "read")) return scopeDenied("read", scopes);
			const limited = rateLimited();
			if (limited) return limited;
			const result = searchDocs(query, docsIndexPath, { limit, offset });
			// Only a genuinely empty result set is a docs gap; an offset past the
			// end of a non-empty result set is just pagination.
			if (result.success && result.result.total === 0) {
				recordZeroResultQuery(query);
			}
			return docsToolResult(result);
		},
	);

	server.registerTool(
		"devicesdk_docs_read",
		{
			title: "Read DeviceSDK docs",
			description: docsDescription(
				"devicesdk_docs_read",
				"Read one docs page or one section of it from the local, offline docs index. " +
					"Pass the `path` returned by devicesdk_docs_search (for example /guides/using-i2c/) " +
					"and optionally the section `anchor` (for example scan-for-devices). With no " +
					"anchor it returns the whole page markdown; output is capped at 32,000 characters " +
					"with a truncation notice. Errors are actionable and include path/anchor " +
					"suggestions.",
			),
			inputSchema: {
				path: z
					.string()
					.min(1)
					.max(MAX_DOC_PARAM_CHARS)
					.describe(
						"Docs page path from devicesdk_docs_search, e.g. /guides/using-i2c/ or guides/using-i2c.",
					),
				anchor: z
					.string()
					.max(MAX_DOC_PARAM_CHARS)
					.optional()
					.describe(
						"Optional section anchor (GitHub-style heading slug), e.g. scan-for-devices.",
					),
			},
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_docs_read,
			annotations: TOOL_ANNOTATIONS.devicesdk_docs_read,
		},
		async ({ path, anchor }) => {
			if (!hasScope(scopes, "read")) return scopeDenied("read", scopes);
			const limited = rateLimited();
			if (limited) return limited;
			return docsToolResult(readDoc(path, docsIndexPath, anchor));
		},
	);

	registerDocsResources(server, deps);
}

function registerDocsResources(server: McpServer, deps: DocsToolDeps): void {
	const { docsIndexPath, scopes } = deps;

	server.registerResource(
		"devicesdk-docs-index",
		"devicesdk://docs/index",
		{
			title: "DeviceSDK docs index",
			description:
				"Map of every offline docs page (path -> title -> sections with anchors) bundled with this server version.",
			mimeType: "application/json",
		},
		async (uri) => {
			requireReadScope(scopes, uri);
			const map = getDocsIndexMap(docsIndexPath);
			if (!map) {
				throw new McpError(
					ErrorCode.InternalError,
					"Docs index is missing, unreadable or corrupt. Rebuild it or set DOCS_INDEX_PATH to a valid index.",
				);
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "application/json",
						text: JSON.stringify(map, null, 2),
					},
				],
			};
		},
	);

	const template = new ResourceTemplate("devicesdk://docs/{+path}", {
		list: async () => {
			// resources/list must not fail for a credential without `read`: return
			// no page resources and let the actual `read` callback surface the
			// scope error. The static index resource is still listed by the SDK.
			if (!hasScope(scopes, "read")) return { resources: [] };
			const map = getDocsIndexMap(docsIndexPath);
			if (!map) return { resources: [] };
			return {
				resources: Object.entries(map.pages)
					// The site root ("/") has no template-matchable URI segment;
					// it stays readable through devicesdk_docs_read.
					.filter(([path]) => path !== "/")
					.map(([path, page]) => ({
						uri: `devicesdk://docs${path}`,
						name: `devicesdk-docs-${path.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "root"}`,
						title: page.title,
						mimeType: "text/markdown",
					})),
			};
		},
	});

	server.registerResource(
		"devicesdk-docs-page",
		template,
		{
			title: "DeviceSDK docs page",
			description:
				"Full markdown of one offline docs page. Use the paths from devicesdk://docs/index.",
			mimeType: "text/markdown",
		},
		async (uri, variables) => {
			requireReadScope(scopes, uri);
			const raw = String(variables.path ?? "");
			let decoded = raw;
			try {
				decoded = decodeURIComponent(raw);
			} catch {
				// Leave malformed escapes as-is; readDoc will return a structured
				// not-found error below.
			}
			const result = readDoc(decoded, docsIndexPath);
			if (!result.success) {
				throw new McpError(
					ErrorCode.InvalidParams,
					`${result.message}. ${result.hint}`,
				);
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text: result.result.markdown,
					},
				],
			};
		},
	);
}
