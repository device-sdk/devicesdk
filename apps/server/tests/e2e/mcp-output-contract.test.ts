import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_SCOPES, type ToolName } from "../../src/mcp/catalog";
import { TOOL_OUTPUT_SCHEMAS } from "../../src/mcp/contracts";
import {
	type DeviceSim,
	deviceScriptSource,
	TestServer,
	type TestUser,
} from "../harness";

/**
 * Plans/016 F2.2, review follow-up: every outputSchema is validated against a
 * REAL response from the running server, not a hand-written sample. The SDK
 * validates structuredContent AFTER the handler ran, so a schema stricter than
 * reality turns a successful physical action into a protocol error; this suite
 * fails if any tool's actual result (including nulls and extra fields) does not
 * satisfy its own contract.
 */
const SCRIPT_PATH = new URL(
	"../../scripts/build-docs-index.ts",
	import.meta.url,
).pathname;
const DOCS_DIR = new URL(
	"../../../../apps/docs/src/content/docs",
	import.meta.url,
).pathname;
const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};
const MODERN_VERSION = "2026-07-28";
const MODERN_META = {
	"io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
	"io.modelcontextprotocol/clientInfo": {
		name: "contracts-test",
		version: "1.0.0",
	},
	"io.modelcontextprotocol/clientCapabilities": {},
};

type Era = "legacy" | "modern";

interface ToolCallResult {
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
	isError: boolean;
}

function toolCall(era: Era, name: string, args: Record<string, unknown> = {}) {
	const params =
		era === "modern"
			? { _meta: MODERN_META, name, arguments: args }
			: { name, arguments: args };
	return {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params,
	};
}

function callHeaders(era: Era, name: string) {
	return era === "modern"
		? {
				...MCP_HEADERS,
				"mcp-protocol-version": MODERN_VERSION,
				"mcp-method": "tools/call",
				"mcp-name": name,
			}
		: MCP_HEADERS;
}

function runOutputContractSuite(
	era: Era,
	suiteName = "outputSchema against real tool responses",
) {
	let srv: TestServer;
	let owner: TestUser;
	let device: DeviceSim | undefined;
	let docsIndexOutDir: string;
	let versions: string[] = [];

	describe(suiteName, () => {
		beforeAll(async () => {
			docsIndexOutDir = mkdtempSync(join(tmpdir(), "dsdk-mcp-contracts-"));
			const indexPath = join(docsIndexOutDir, "docs-index.sqlite");
			const proc = Bun.spawnSync([
				"bun",
				"run",
				SCRIPT_PATH,
				DOCS_DIR,
				indexPath,
			]);
			if (proc.exitCode !== 0) {
				throw new Error(`docs index build failed: ${proc.stderr.toString()}`);
			}
			srv = await TestServer.start({ DOCS_INDEX_PATH: indexPath });

			owner = await srv.register({
				email: `mcp-contracts-${crypto.randomUUID()}@example.com`,
			});
			await srv.post("/v1/projects", {
				token: owner.token,
				body: { project_slug: "contracts", name: "Contracts" },
			});
			await srv.post("/v1/projects/contracts/devices", {
				token: owner.token,
				body: { device_id: "dev", name: "Dev" },
			});
			await srv.put("/v1/projects/contracts/devices/dev/script", {
				token: owner.token,
				body: { script: deviceScriptSource(), entrypoint: "Entry" },
			});

			device = await srv.connectDevice(owner.token, "contracts", "dev");
			device.startAutoAck();
			device.sendConnected();
			// Wait for the handshake so status/send_command see capabilities.
			const deadline = Date.now() + 5000;
			while (Date.now() < deadline) {
				const status = await srv.get(
					"/v1/projects/contracts/devices/dev/status",
					{
						token: owner.token,
					},
				);
				const result = (
					status.body as { result?: { capabilities?: string[] | null } }
				).result;
				// Commands need the handshake, which comes after `connected`.
				if (result?.capabilities?.length) break;
				await Bun.sleep(25);
			}
		});

		afterAll(async () => {
			await device?.close();
			await srv.stop();
			rmSync(docsIndexOutDir, { recursive: true, force: true });
		});

		async function callAndValidate(
			name: ToolName,
			args: Record<string, unknown> = {},
		): Promise<Record<string, unknown>> {
			const res = await srv.post("/mcp", {
				token: owner.token,
				body: toolCall(era, name, args),
				headers: callHeaders(era, name),
			});
			const call = (res.body as { result?: ToolCallResult }).result;
			expect({
				name,
				http: res.status,
				isError: call?.isError,
				error: (call?.structuredContent as { error?: unknown } | undefined)
					?.error,
			}).toEqual({ name, http: 200, isError: false, error: undefined });
			const parsed = TOOL_OUTPUT_SCHEMAS[name].safeParse(
				call?.structuredContent,
			);
			expect({
				name,
				ok: parsed.success,
				issues: parsed.error?.issues,
			}).toEqual({ name, ok: true, issues: undefined });
			return (call?.structuredContent ?? {}) as Record<string, unknown>;
		}

		test("read tools: real results validate, nulls included", async () => {
			await callAndValidate("devicesdk_whoami");
			const projects = await callAndValidate("devicesdk_list_projects");
			expect(
				(projects.result as { items: unknown[] }).items.length,
			).toBeGreaterThan(0);
			// A fresh device has null name/description/firmware columns.
			await callAndValidate("devicesdk_list_devices", {
				projectId: "contracts",
			});
			await callAndValidate("devicesdk_device_status", {
				projectId: "contracts",
				deviceId: "dev",
			});
			const deviceStatus = await callAndValidate("devicesdk_device_status", {
				projectId: "contracts",
				deviceId: "dev",
			});
			const statusResult = deviceStatus.result as {
				untrusted_fields?: string[];
			};
			expect(statusResult.untrusted_fields).toContain("trust_seq");
			expect(statusResult.untrusted_fields).toContain("ota_key_ids");
			expect(statusResult.untrusted_fields).toContain("ca_ids");
			await callAndValidate("devicesdk_device_logs", {
				projectId: "contracts",
				deviceId: "dev",
			});
			await callAndValidate("devicesdk_metrics", {
				projectId: "contracts",
				deviceId: "dev",
			});
			await callAndValidate("devicesdk_metrics", { projectId: "contracts" });
			await callAndValidate("devicesdk_env_list", { projectId: "contracts" });
			await callAndValidate("devicesdk_get_entities", {
				projectId: "contracts",
				deviceId: "dev",
			});
			await callAndValidate("devicesdk_device_state", {
				projectId: "contracts",
				deviceId: "dev",
			});
			await callAndValidate("devicesdk_device_state", {
				projectId: "contracts",
				deviceId: "dev",
				entity: "temperature",
			});
			await callAndValidate("devicesdk_device_kv", {
				projectId: "contracts",
				deviceId: "dev",
			});
			const listed = await callAndValidate("devicesdk_list_versions", {
				projectId: "contracts",
				deviceId: "dev",
			});
			versions = (listed.result as { version_id: string }[]).map(
				(v) => v.version_id,
			);
			await callAndValidate("devicesdk_get_script_version", {
				projectId: "contracts",
				deviceId: "dev",
			});
			await callAndValidate("devicesdk_get_script_version", {
				projectId: "contracts",
				deviceId: "dev",
				versionId: versions[0],
			});
			await callAndValidate("devicesdk_diagnostics", {
				projectId: "contracts",
				deviceId: "dev",
			});
		});

		test("write tools: real results and plans validate", async () => {
			await callAndValidate("devicesdk_env_set", {
				projectId: "contracts",
				vars: { CONTRACT_KEY: "1" },
			});
			await callAndValidate("devicesdk_env_delete", {
				projectId: "contracts",
				key: "CONTRACT_KEY",
			});

			// send_command: a real hardware call (auto-acked by the simulator) and a
			// dry-run plan.
			await callAndValidate("devicesdk_send_command", {
				projectId: "contracts",
				deviceId: "dev",
				type: "get_pin_state",
				payload: { pin: 1, mode: "digital" },
			});
			await callAndValidate("devicesdk_send_command", {
				projectId: "contracts",
				deviceId: "dev",
				type: "get_pin_state",
				payload: { pin: 1, mode: "digital" },
				confirm: true,
				plan_token: "unused-token-contract-check",
			});
			await callAndValidate("devicesdk_send_command", {
				projectId: "contracts",
				deviceId: "dev",
				type: "reboot",
				dry_run: true,
			});

			// upload_script: plan + real (confirmed) and dry-run plan.
			const uploadPlan = await callAndValidate("devicesdk_upload_script", {
				projectId: "contracts",
				deviceId: "dev",
				script: deviceScriptSource("Second"),
				entrypoint: "Second",
				dry_run: true,
			});
			await callAndValidate("devicesdk_upload_script", {
				projectId: "contracts",
				deviceId: "dev",
				script: deviceScriptSource("Second"),
				entrypoint: "Second",
				confirm: true,
				plan_token: (uploadPlan.result as Record<string, unknown>).plan_token,
			});
			await callAndValidate("devicesdk_upload_script", {
				projectId: "contracts",
				deviceId: "dev",
				script: deviceScriptSource("Third"),
				entrypoint: "Third",
				dry_run: true,
			});

			// deploy_version: plan + real (confirmed) and dry-run plan.
			expect(versions.length).toBeGreaterThan(0);
			const first = versions[versions.length - 1];
			const deployPlan = await callAndValidate("devicesdk_deploy_version", {
				projectId: "contracts",
				deviceId: "dev",
				versionId: first,
				dry_run: true,
			});
			await callAndValidate("devicesdk_deploy_version", {
				projectId: "contracts",
				deviceId: "dev",
				versionId: first,
				confirm: true,
				plan_token: (deployPlan.result as Record<string, unknown>).plan_token,
			});
			await callAndValidate("devicesdk_deploy_version", {
				projectId: "contracts",
				deviceId: "dev",
				versionId: first,
				dry_run: true,
			});
		});

		test("docs tools: real search and read results validate", async () => {
			const search = await callAndValidate("devicesdk_docs_search", {
				query: "gpio",
			});
			const matches = (
				search.result as { matches: { path: string; anchor: string }[] }
			).matches;
			expect(matches.length).toBeGreaterThan(0);
			await callAndValidate("devicesdk_docs_read", {
				path: matches[0]?.path,
				anchor: matches[0]?.anchor,
			});
			await callAndValidate("devicesdk_docs_read", { path: "/mcp/" });
		});

		test("the lifecycle tools are covered by mcp-catalog.test.ts", () => {
			// create/update project+device, deploy_batch and token rotation need
			// destructive or admin flows and are exercised (and schema-validated) in
			// mcp-catalog.test.ts. Together the two files cover the whole catalogue.
			expect(TOOL_SCOPES.devicesdk_create_project).toBe("write");
		});
	});
}

runOutputContractSuite("legacy");
runOutputContractSuite(
	"modern",
	"outputSchema against real tool responses (modern 2026-07-28)",
);
