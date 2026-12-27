import type { McpServer } from "@modelcontextprotocol/server";
import { registerDocsTools } from "./docsTools";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { createToolHelpers, type ToolDeps } from "./toolHelpers";
import { registerAdminTools } from "./toolsAdmin";
import { registerCredentialTools } from "./toolsCredentials";
import { registerDeviceTools } from "./toolsDevice";
import { registerDiagnosticsTools } from "./toolsDiagnostics";
import { registerGalleryTools } from "./toolsGallery";
import { registerProjectTools } from "./toolsProjects";
import { registerReadTools } from "./toolsRead";
import { registerReadMoreTools } from "./toolsReadMore";
import { registerSimulateTool } from "./toolsSimulate";
import { registerWriteTools } from "./toolsWrite";

/**
 * Tool registry: the read-only and mutating/physical modules behind one entry
 * point, plus the self-contained docs tools/resources (F2.5). The catalogue
 * (names, scopes, REST routes) lives in catalog.ts, the output/annotation
 * contracts in contracts.ts.
 *
 * `TOOL_SCOPES`, `TOOL_ROUTES` and `COMMAND_TYPES` are re-exported here because
 * tests and the route-scope checks import them from this module.
 */
export { COMMAND_TYPES, TOOL_ROUTES, TOOL_SCOPES } from "./catalog";
export type { LoopbackFn, ToolDeps } from "./toolHelpers";

/** Registers every devicesdk_* tool on `server`, wired to the given loopback. */
export function registerTools(server: McpServer, deps: ToolDeps): void {
	const helpers = createToolHelpers(deps);
	registerReadTools(server, helpers, deps);
	registerReadMoreTools(server, helpers, deps);
	registerGalleryTools(server, helpers);
	registerProjectTools(server, helpers, deps);
	registerWriteTools(server, helpers, deps);
	registerSimulateTool(server, helpers, deps);
	registerAdminTools(server, helpers, deps);
	registerDiagnosticsTools(server, helpers, deps);
	registerDeviceTools(server, helpers, deps);
	registerCredentialTools(server, helpers, deps);
	registerResources(server, helpers, deps);
	registerPrompts(server);
	// Docs tools/resources never re-enter REST (local FTS index) and live in
	// their own module to keep this file focused.
	registerDocsTools(server, {
		docsIndexPath: deps.docsIndexPath,
		scopes: deps.scopes,
		consumeRateLimit: deps.consumeRateLimit,
	});
}
