import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { TestServer, type TestUser } from "../harness";

/**
 * plans/016 F6.1: the backup tools are discoverable through MCP, require
 * admin + confirm, and never stream the archive back to the agent.
 */
const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface ToolOutcome {
	isError: boolean;
	result?: Record<string, unknown>;
	error?: { code: string; details?: Record<string, unknown> };
}

let srv: TestServer;
let owner: TestUser;

function rpc(method: string, params: Record<string, unknown>) {
	return { jsonrpc: "2.0", id: 1, method, params };
}

async function callTool(
	name: string,
	args: Record<string, unknown>,
	token = owner.token,
): Promise<ToolOutcome> {
	const res = await srv.post("/mcp", {
		token,
		body: rpc("tools/call", { name, arguments: args }),
		headers: MCP_HEADERS,
	});
	expect(res.status).toBe(200);
	const body = res.body as {
		result?: {
			isError?: boolean;
			structuredContent?: Record<string, unknown>;
			content?: { text?: string }[];
		};
	};
	const structured = body.result?.structuredContent;
	const parsed = (() => {
		try {
			return JSON.parse(body.result?.content?.[0]?.text ?? "{}") as {
				error?: ToolOutcome["error"];
			};
		} catch {
			return {};
		}
	})();
	return {
		isError: Boolean(body.result?.isError),
		result: structured,
		error: parsed.error,
	};
}

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({ email: "mcp-backup@example.com" });
	await srv.post("/v1/projects", {
		token: owner.token,
		body: { project_slug: "mcp", name: "MCP" },
	});
});

afterAll(async () => {
	await srv.stop();
});

describe("devicesdk_backup_* tools", () => {
	test("create plans first, needs admin, then writes an archive", async () => {
		const plan = await callTool("devicesdk_backup_create", {});
		expect(plan.isError).toBe(false);
		const planResult = plan.result?.result as Record<string, unknown>;
		expect(planResult.requires_confirmation).toBe(true);
		expect(planResult.executed).toBe(false);
		expect(typeof planResult.plan_token).toBe("string");

		const notePlan = await callTool("devicesdk_backup_create", {
			note: "from mcp",
		});
		expect(notePlan.isError).toBe(false);
		const notePlanResult = notePlan.result?.result as Record<string, unknown>;
		expect(typeof notePlanResult.plan_token).toBe("string");

		const dryRun = await callTool("devicesdk_backup_create", { dry_run: true });
		expect((dryRun.result?.result as Record<string, unknown>).dry_run).toBe(
			true,
		);
		expect(
			typeof (dryRun.result?.result as Record<string, unknown>).plan_token,
		).toBe("string");

		const reader = await srv.post("/v1/tokens", {
			token: owner.token,
			body: { description: "reader", scopes: ["read"] },
		});
		const readToken = (reader.body as { result: { token: string } }).result
			.token;
		const denied = await callTool(
			"devicesdk_backup_create",
			{ confirm: true },
			readToken,
		);
		expect(denied.error?.code).toBe("insufficient_scope");

		const created = await callTool("devicesdk_backup_create", {
			confirm: true,
			note: "from mcp",
			plan_token: notePlanResult.plan_token,
		});
		expect(created.isError).toBe(false);
		const backup = (
			created.result?.result as { backup: { id: string; file: string } }
		).backup;
		expect(backup.id).toMatch(/^backup-/);
		// The archive is on disk and was not returned in the tool result.
		const files = await readdir(srv.services.config.backupsDir);
		expect(files).toContain(`${backup.id}.tar.gz`);
		expect(JSON.stringify(created.result)).not.toContain("DSBK1");
	});

	test("list returns the archive metadata", async () => {
		const listed = await callTool("devicesdk_backup_list", {});
		expect(listed.isError).toBe(false);
		const result = listed.result?.result as {
			items: { id: string; encrypted: boolean }[];
			count: number;
		};
		expect(result.count).toBeGreaterThan(0);
		expect(result.items[0]?.id).toMatch(/^backup-/);
	});
});
