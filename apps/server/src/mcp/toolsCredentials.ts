import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { API_TOKEN_GRANTABLE_SCOPES } from "../foundation/scopes";
import { scopedDescription } from "./catalog";
import { TOOL_ANNOTATIONS, TOOL_OUTPUT_SCHEMAS } from "./contracts";
import {
	errorEnvelope,
	errorResult,
	successResult,
	toolResultFromLoopback,
} from "./errors";
import { type PlanControls, planControls, planGate } from "./planGate";
import {
	deviceIdParam,
	projectIdParam,
	type ToolDeps,
	type ToolHelpers,
} from "./toolHelpers";

const TOKENS = ["v1", "tokens"];
const CLI_TOKENS = ["v1", "tokens", "cli"];

interface TokenRow {
	id: string;
	description?: string | null;
	last_four?: string;
	created_at?: number;
	scopes?: string[];
}

/** API, OAuth and CLI tokens, device credential revocation and test alerts. */
export function registerCredentialTools(
	server: McpServer,
	helpers: ToolHelpers,
	_deps: ToolDeps,
): void {
	const { call, rest, guarded, fetchDeviceSnapshot } = helpers;

	server.registerTool(
		"devicesdk_list_tokens",
		{
			title: TOOL_ANNOTATIONS.devicesdk_list_tokens.title,
			description: scopedDescription(
				"devicesdk_list_tokens",
				"List the credentials of this account: `items` has the API tokens and those " +
					"created by OAuth or for a device (`managed: true`), `cli_tokens` has the CLI " +
					"logins. The token values are never returned, only the last four characters.",
			),
			inputSchema: z.object({
				page: z.number().int().min(1).optional(),
				per_page: z.number().int().min(1).max(100).optional(),
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_list_tokens,
			annotations: TOOL_ANNOTATIONS.devicesdk_list_tokens,
		},
		guarded(
			"devicesdk_list_tokens",
			async (query: { page?: number; per_page?: number }) => {
				const tokens = await rest("devicesdk_list_tokens", "GET", TOKENS, {
					query,
				});
				if (tokens.status !== 200) return toolResultFromLoopback(tokens);
				const cli = await rest("devicesdk_list_tokens", "GET", CLI_TOKENS);
				if (cli.status !== 200) return toolResultFromLoopback(cli);
				return successResult({
					success: true,
					result: {
						...(tokens.body as { result: Record<string, unknown> }).result,
						cli_tokens: (cli.body as { result: unknown }).result,
					},
				});
			},
		),
	);

	server.registerTool(
		"devicesdk_create_token",
		{
			title: TOOL_ANNOTATIONS.devicesdk_create_token.title,
			description: scopedDescription(
				"devicesdk_create_token",
				"Create an API token for this account. It does not expire. The value is returned " +
					"only once: hand it to the user, never log it or store it elsewhere. Ask for the " +
					"fewest scopes that work; `admin` includes all the others. Needs " +
					"`confirm: true` with the plan_token from the plan.",
			),
			inputSchema: z.object({
				description: z.string().max(100).optional(),
				scopes: z
					.array(z.enum(API_TOKEN_GRANTABLE_SCOPES))
					.min(1)
					.max(4)
					.optional()
					.describe('Defaults to ["read", "write"].'),
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_create_token,
			annotations: TOOL_ANNOTATIONS.devicesdk_create_token,
		},
		guarded(
			"devicesdk_create_token",
			async ({
				description,
				scopes = ["read", "write"],
				...controls
			}: { description?: string; scopes?: string[] } & PlanControls) => {
				const gate = await planGate(
					helpers,
					"devicesdk_create_token",
					controls,
					{
						args: { description: description ?? null, scopes },
						state: null,
						effects: [
							`Creates a permanent credential with these scopes: ${scopes.join(", ")}. It works until someone revokes it.`,
						],
					},
				);
				if (gate) return gate;
				return call("devicesdk_create_token", "POST", TOKENS, {
					body: { description, scopes },
				});
			},
		),
	);

	server.registerTool(
		"devicesdk_revoke_token",
		{
			title: TOOL_ANNOTATIONS.devicesdk_revoke_token.title,
			description: scopedDescription(
				"devicesdk_revoke_token",
				"Revoke a credential listed by devicesdk_list_tokens. Whoever uses it loses access " +
					"at once, including this session if it is its own token. For a device credential " +
					"use devicesdk_device_token_revoke. Needs `confirm: true` with the plan_token " +
					"from the plan.",
			),
			inputSchema: z.object({
				tokenId: z.uuid().describe("The id from devicesdk_list_tokens."),
				kind: z
					.enum(["api", "cli"])
					.optional()
					.describe('"cli" for an entry of `cli_tokens`. Defaults to "api".'),
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_revoke_token,
			annotations: TOOL_ANNOTATIONS.devicesdk_revoke_token,
		},
		guarded(
			"devicesdk_revoke_token",
			async ({
				tokenId,
				kind = "api",
				...controls
			}: { tokenId: string; kind?: "api" | "cli" } & PlanControls) => {
				const path = kind === "cli" ? CLI_TOKENS : TOKENS;
				const listed = await rest("devicesdk_revoke_token", "GET", path, {
					query: kind === "cli" ? {} : { per_page: 100 },
				});
				if (listed.status !== 200) return toolResultFromLoopback(listed);
				const result = (listed.body as { result: unknown }).result as
					| TokenRow[]
					| { items: TokenRow[]; has_more: boolean };
				const page = Array.isArray(result)
					? { items: result, has_more: false }
					: result;
				const token = page.items.find((row) => row.id === tokenId);
				if (!token && !page.has_more) {
					return errorResult(
						errorEnvelope("not_found", {
							message: `No ${kind} token has this id.`,
							hint: "Use an id from devicesdk_list_tokens, with the matching kind.",
							details: { tokenId, kind },
						}),
					);
				}
				const gate = await planGate(
					helpers,
					"devicesdk_revoke_token",
					controls,
					{
						args: { tokenId, kind },
						state: { id: token?.id ?? null },
						plan: {
							token: token
								? {
										description: token.description ?? null,
										last_four: token.last_four ?? null,
										created_at: token.created_at ?? null,
										scopes: token.scopes ?? [],
									}
								: null,
						},
						effects: [
							"Revokes this credential: every client that uses it gets 401 from now on. It cannot be restored.",
						],
					},
				);
				if (gate) return gate;
				return call(
					"devicesdk_revoke_token",
					"DELETE",
					[...path, tokenId],
					undefined,
					() => ({ success: true, result: { revoked: true, id: tokenId } }),
				);
			},
		),
	);

	server.registerTool(
		"devicesdk_device_token_revoke",
		{
			title: TOOL_ANNOTATIONS.devicesdk_device_token_revoke.title,
			description: scopedDescription(
				"devicesdk_device_token_revoke",
				"Revoke the credential of a device, for example when it was lost, and close its " +
					"connection. It cannot connect again until it is flashed with a new image. To " +
					"replace the credential use devicesdk_device_token_rotate. Needs " +
					"`confirm: true` with the plan_token from the plan.",
			),
			inputSchema: z.object({
				projectId: projectIdParam,
				deviceId: deviceIdParam,
				...planControls,
			}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_device_token_revoke,
			annotations: TOOL_ANNOTATIONS.devicesdk_device_token_revoke,
		},
		guarded(
			"devicesdk_device_token_revoke",
			async ({
				projectId,
				deviceId,
				...controls
			}: { projectId: string; deviceId: string } & PlanControls) => {
				const { snapshot, lookup } = await fetchDeviceSnapshot(
					projectId,
					deviceId,
				);
				if (lookup === "not_found") {
					return errorResult(
						errorEnvelope("not_found", {
							message: "Project or device not found.",
							details: { projectId, deviceId },
						}),
					);
				}
				const gate = await planGate(
					helpers,
					"devicesdk_device_token_revoke",
					controls,
					{
						args: { projectId, deviceId },
						state: { device: snapshot, lookup },
						validation: { device_connected: snapshot.connected },
						effects: [
							"Revokes the device credential and closes its connection: the device stays offline until someone flashes it again over USB.",
						],
					},
				);
				if (gate) return gate;
				return call("devicesdk_device_token_revoke", "DELETE", [
					"v1",
					"projects",
					projectId,
					"devices",
					deviceId,
					"token",
				]);
			},
		),
	);

	server.registerTool(
		"devicesdk_test_alert",
		{
			title: TOOL_ANNOTATIONS.devicesdk_test_alert.title,
			description: scopedDescription(
				"devicesdk_test_alert",
				"Send a test alert to the targets configured on the server (webhook, ntfy) and " +
					"return the outcome of each one. To silence the alerts of one device, use " +
					"devicesdk_update_device with `alertsMuted`.",
			),
			inputSchema: z.object({}),
			outputSchema: TOOL_OUTPUT_SCHEMAS.devicesdk_test_alert,
			annotations: TOOL_ANNOTATIONS.devicesdk_test_alert,
		},
		guarded("devicesdk_test_alert", async () =>
			call("devicesdk_test_alert", "POST", ["v1", "admin", "alerts", "test"]),
		),
	);
}
