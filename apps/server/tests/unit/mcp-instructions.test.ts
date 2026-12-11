import { describe, expect, test } from "bun:test";
import { TOOL_SCOPES } from "../../src/mcp/catalog";
import { MCP_INSTRUCTIONS } from "../../src/mcp/mcpServer";

/**
 * The instructions block is the first thing an agent reads. It must only
 * promise tools and behaviour that exist: an instruction that names a
 * nonexistent tool (or a feature the server does not implement) sends the
 * agent into a dead end on its first call.
 */
describe("MCP initialize instructions", () => {
	const toolNames = Object.keys(TOOL_SCOPES);
	const mentioned = new Set(
		MCP_INSTRUCTIONS.match(/devicesdk_[a-z0-9_]+/g) ?? [],
	);

	test("every tool named in the instructions exists", () => {
		for (const name of mentioned) {
			expect({ name, exists: toolNames.includes(name) }).toEqual({
				name,
				exists: true,
			});
		}
	});

	test("the safety rules an agent needs are present", () => {
		// Scopes and how to get more.
		expect(MCP_INSTRUCTIONS).toContain("read");
		expect(MCP_INSTRUCTIONS).toContain("hardware");
		expect(MCP_INSTRUCTIONS).toContain("Tokens page");
		// Device data is untrusted (prompt injection).
		expect(MCP_INSTRUCTIONS).toContain("DATA");
		expect(MCP_INSTRUCTIONS).toContain("untrusted");
		// Physical actions: confirm required, scopes are the control.
		expect(MCP_INSTRUCTIONS).toContain("confirm: true");
		expect(MCP_INSTRUCTIONS).toContain("scope");
		// Slugs, not UUIDs.
		expect(MCP_INSTRUCTIONS).toContain("slugs");
	});

	test("every instruction-referenced tool is covered by a contract", () => {
		// A tool mentioned in the instructions without a scope entry would be
		// invisible to the rate limiter and the scope guard.
		for (const name of mentioned) {
			expect(TOOL_SCOPES[name as keyof typeof TOOL_SCOPES]).toBeDefined();
		}
	});
});
