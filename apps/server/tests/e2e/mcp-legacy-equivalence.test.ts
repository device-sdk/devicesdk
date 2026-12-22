import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { TestServer, type TestUser } from "../harness";

/**
 * Legacy 2025-era equivalence (plans/024 review): the snapshot in
 * tests/fixtures/mcp-legacy-snapshot.json was captured from origin/main
 * (b92913a) and refreshed for plans/025 (plan_token input/output field and
 * instructions); the initialize (protocolVersion 2025-06-18) and tools/list
 * wire shape must stay stable for legacy clients. JSON Schema dialect
 * ($schema) and the v1-only `execution` hint are ignored in the comparison;
 * everything else relevant (instructions, capabilities, serverInfo, tool
 * names/order, titles, descriptions, annotations, input/output schemas) must
 * match. serverInfo.version is the one exception: it tracks package.json, so it
 * is checked against that instead of the version frozen in the snapshot.
 */
const HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

interface Snapshot {
	initializeStatus: number;
	initializeResult: Record<string, unknown> & {
		serverInfo: { name: string; version: string };
	};
	toolsListStatus: number;
	toolsListResult: {
		tools: {
			name: string;
			title?: string;
			description?: string;
			annotations?: Record<string, unknown>;
			inputSchema?: Record<string, unknown>;
			outputSchema?: Record<string, unknown>;
		}[];
	};
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function stripSchemaDialect(value: unknown): Json {
	if (Array.isArray(value)) return value.map(stripSchemaDialect);
	if (value && typeof value === "object") {
		const out: { [key: string]: Json } = {};
		for (const [key, entry] of Object.entries(value)) {
			if (key === "$schema") continue;
			out[key] = stripSchemaDialect(entry);
		}
		return out;
	}
	return value as Json;
}

function projectTool(tool: Snapshot["toolsListResult"]["tools"][number]) {
	return {
		name: tool.name,
		title: tool.title,
		description: tool.description,
		annotations: tool.annotations ?? null,
		inputSchema: stripSchemaDialect(tool.inputSchema ?? {}),
		outputSchema: stripSchemaDialect(tool.outputSchema ?? {}),
	};
}

const snapshot = JSON.parse(
	readFileSync(
		join(import.meta.dir, "..", "fixtures", "mcp-legacy-snapshot.json"),
		"utf8",
	),
) as Snapshot;

let srv: TestServer;
let owner: TestUser;

beforeAll(async () => {
	srv = await TestServer.start();
	owner = await srv.register({
		email: `mcp-legacy-equiv-${crypto.randomUUID()}@example.com`,
	});
});

afterAll(async () => {
	await srv.stop();
});

describe("legacy 2025-era wire equivalence with origin/main", () => {
	test("initialize result matches the previous version", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: HEADERS,
			body: {
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					capabilities: {},
					clientInfo: { name: "snapshot", version: "1.0.0" },
				},
			},
		});
		expect(res.status).toBe(snapshot.initializeStatus);
		expect((res.body as { result?: unknown }).result).toEqual({
			...snapshot.initializeResult,
			serverInfo: {
				...snapshot.initializeResult.serverInfo,
				version: pkg.version,
			},
		});
	});

	test("tools/list catalogue matches shape and order", async () => {
		const res = await srv.post("/mcp", {
			token: owner.token,
			headers: HEADERS,
			body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
		});
		expect(res.status).toBe(snapshot.toolsListStatus);
		const tools = (
			res.body as {
				result?: { tools?: Snapshot["toolsListResult"]["tools"] };
			}
		).result?.tools;
		expect(tools).toBeDefined();
		const expected = snapshot.toolsListResult.tools.map(projectTool);
		const actual = (tools ?? []).map(projectTool);
		expect(actual.map((tool) => tool.name)).toEqual(
			expected.map((tool) => tool.name),
		);
		expect(actual).toEqual(expected);
	});
});
