import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	errorEnvelope,
	errorFromRest,
	errorResult,
	invalidSlugSegment,
	isUuidLike,
	MCP_ERROR_CODES,
	type McpErrorCode,
	successResult,
	toolResultFromLoopback,
} from "../../src/mcp/errors";

const ERRORS_DOCS_DIR = new URL(
	"../../../../apps/docs/src/content/docs/errors/",
	import.meta.url,
).pathname;

/**
 * MCP codes whose docs page intentionally keeps the REST error name. The
 * `token_invalid` envelope already links to `/errors/invalid_token/`, which is
 * the shared REST/MCP credential error page.
 */
const ERROR_PAGE_ALIASES: Partial<Record<McpErrorCode, string>> = {
	token_invalid: "invalid_token",
};

/**
 * One mapping table, tested per class (plans/016 F2.1): every REST failure an
 * agent can hit has to come out with a stable code, an actionable hint, a docs
 * link and a coherent `retryable`.
 */
describe("REST response -> MCP error envelope", () => {
	test("400 without a code is invalid_request", () => {
		const envelope = errorFromRest({
			status: 400,
			body: { success: false, error: "Command payload too large (max 4KB)" },
		});
		expect(envelope).toMatchObject({
			code: "invalid_request",
			message: "Command payload too large (max 4KB)",
			retryable: false,
			docs: "https://docs.devicesdk.com/errors/invalid_request/",
		});
		expect(envelope.hint.length).toBeGreaterThan(20);
		expect(envelope.details).toEqual({ status: 400 });
	});

	test("400 with command_not_supported keeps the server code, hint and docs", () => {
		const envelope = errorFromRest({
			status: 400,
			body: {
				success: false,
				error:
					"Command 'dht_read' is not supported by esp32c61 firmware 0.4.0.",
				code: "command_not_supported",
				hint: "Reflash the device ...",
				docs: "https://docs.devicesdk.com/concepts/device-api/#command-capabilities",
			},
		});
		expect(envelope.code).toBe("command_not_supported");
		expect(envelope.hint).toBe("Reflash the device ...");
		expect(envelope.docs).toContain("/errors/command_not_supported/");
		expect(envelope.retryable).toBe(false);
		expect(envelope.details).toEqual({
			status: 400,
			rest_code: "command_not_supported",
		});
	});

	test("401 is token_invalid, and token_scope_missing is preserved", () => {
		expect(
			errorFromRest({ status: 401, body: { success: false, error: "expired" } })
				.code,
		).toBe("token_invalid");

		const scoped = errorFromRest({
			status: 401,
			body: { success: false, error: "no scopes", code: "token_scope_missing" },
		});
		expect(scoped.code).toBe("token_scope_missing");
		expect(scoped.docs).toContain("/errors/token_scope_missing/");
	});

	test("403 insufficient_scope keeps required/granted and the route hint", () => {
		const envelope = errorFromRest({
			status: 403,
			body: {
				success: false,
				error: "This request needs the `hardware` scope.",
				code: "insufficient_scope",
				required: ["hardware"],
				granted: ["read", "write"],
				hint: "Create an API token with the `hardware` scope ...",
			},
		});
		expect(envelope.code).toBe("insufficient_scope");
		expect(envelope.details).toEqual({
			status: 403,
			rest_code: "insufficient_scope",
			required: ["hardware"],
			granted: ["read", "write"],
		});
		expect(envelope.hint).toContain("hardware");
		expect(envelope.retryable).toBe(false);
	});

	test("an unknown 403 code still maps to insufficient_scope", () => {
		const envelope = errorFromRest({
			status: 403,
			body: { success: false, error: "nope", code: "route_scope_undeclared" },
		});
		expect(envelope.code).toBe("insufficient_scope");
		expect(envelope.details?.rest_code).toBe("route_scope_undeclared");
	});

	test("404 is not_found, or invalid_slug only for project/device ids", () => {
		const notFound = errorFromRest({
			status: 404,
			body: { success: false, error: "Project not found" },
			segments: ["v1", "projects", "mcp-proj", "devices"],
		});
		expect(notFound.code).toBe("not_found");
		expect(notFound.hint).toContain("slug");
		expect(notFound.docs).toBe("https://docs.devicesdk.com/errors/not_found/");

		const uuid = "a1b2c3d4-0000-4000-8000-000000000000";
		const invalidSlug = errorFromRest(
			{
				status: 404,
				body: { success: false, error: "Project not found" },
			},
			["v1", "projects", uuid, "devices"],
		);
		expect(invalidSlug.code).toBe("invalid_slug");
		expect(invalidSlug.message).toContain(uuid);
		expect(invalidSlug.docs).toBe(
			"https://docs.devicesdk.com/errors/invalid_slug/",
		);
		expect(isUuidLike(uuid)).toBe(true);
		expect(isUuidLike("mcp-proj")).toBe(false);

		// A version id is a UUID by design: a missing version is not_found.
		const missingVersion = errorFromRest(
			{
				status: 404,
				body: { success: false, error: "Version not found" },
			},
			[
				"v1",
				"projects",
				"mcp-proj",
				"devices",
				"dev1",
				"script",
				"versions",
				uuid,
				"deploy",
			],
		);
		expect(missingVersion.code).toBe("not_found");
		expect(missingVersion.message).toBe("Version not found");

		// Same for a device id in a normal position: it IS a slug slot.
		const devicesSlot = errorFromRest(
			{ status: 404, body: { success: false, error: "Device not found" } },
			["v1", "projects", "mcp-proj", "devices", uuid],
		);
		expect(devicesSlot.code).toBe("invalid_slug");
	});

	test("invalidSlugSegment ignores ids that are not in slug slots", () => {
		const uuid = "a1b2c3d4-0000-4000-8000-000000000000";
		expect(invalidSlugSegment(["v1", "projects", uuid])).toBe(uuid);
		expect(invalidSlugSegment(["v1", "projects", "p", "devices", uuid])).toBe(
			uuid,
		);
		expect(
			invalidSlugSegment([
				"v1",
				"projects",
				"p",
				"devices",
				"d",
				"script",
				"versions",
				uuid,
				"deploy",
			]),
		).toBeUndefined();
		expect(
			invalidSlugSegment(["v1", "projects", "p", "env", uuid]),
		).toBeUndefined();
	});

	test("409 is a conflict that needs a look first", () => {
		const envelope = errorFromRest({ status: 409, body: { error: "changed" } });
		expect(envelope.code).toBe("conflict");
		expect(envelope.retryable).toBe(false);
	});

	test("429 is rate_limited and carries Retry-After in details", () => {
		const envelope = errorFromRest({
			status: 429,
			body: {
				success: false,
				error: "Rate limit exceeded. Try again shortly.",
			},
			headers: { "retry-after": "12" },
		});
		expect(envelope.code).toBe("rate_limited");
		expect(envelope.retryable).toBe(true);
		expect(envelope.details).toEqual({
			status: 429,
			retry_after_seconds: 12,
		});
	});

	test("504 is a retryable device_timeout", () => {
		const envelope = errorFromRest({ status: 504, body: { error: "timeout" } });
		expect(envelope.code).toBe("device_timeout");
		expect(envelope.retryable).toBe(true);
		expect(envelope.docs).toBe(
			"https://docs.devicesdk.com/errors/device_timeout/",
		);
	});

	test("5xx bodies never reach the agent: fixed message, no raw detail", () => {
		const envelope = errorFromRest({
			status: 500,
			body: {
				success: false,
				error:
					"ENOENT: open '/srv/apps/devicesdk/data.sqlite-wal' failed; SQLITE_BUSY",
			},
		});
		expect(envelope.code).toBe("internal_error");
		expect(envelope.retryable).toBe(false);
		expect(envelope.message).toBe("The server failed to process this request.");
		expect(envelope.message).not.toContain("ENOENT");
		expect(JSON.stringify(envelope)).not.toContain("data.sqlite");
		expect(envelope.details).toEqual({ status: 500 });
	});

	test("a 2xx with success:false or an empty body is internal_error", () => {
		for (const result of [
			{ status: 200, body: { success: false } },
			{ status: 200, body: undefined },
			{ status: 200, body: null },
		]) {
			const envelope = errorFromRest(result);
			expect(envelope.code).toBe("internal_error");
			expect(envelope.retryable).toBe(false);
		}
	});

	test("rest error detail is capped: 5 entries, 300 chars each", () => {
		const many = Array.from({ length: 9 }, (_, i) => ({
			message: `${i}:${"x".repeat(1000)}`,
		}));
		const envelope = errorFromRest({
			status: 400,
			body: {
				success: false,
				error: "Script validation failed",
				errors: many,
				warnings: many,
			},
		});
		const errors = envelope.details?.errors as { message: string }[];
		expect(errors).toHaveLength(5);
		for (const entry of errors) {
			expect(entry.message.length).toBeLessThanOrEqual(303);
		}
		expect((envelope.details?.warnings as unknown[]).length).toBe(5);
	});

	test("script validation detail is preserved in details.errors", () => {
		const envelope = errorFromRest({
			status: 400,
			body: {
				success: false,
				error: "Script validation failed: Script does not export X",
				errors: [{ message: "Script does not export X" }],
				warnings: [],
			},
		});
		expect(envelope.code).toBe("invalid_request");
		expect(envelope.details?.errors).toEqual([
			{ message: "Script does not export X" },
		]);
	});

	test("every code has a docs link and an explicit retryable flag", () => {
		for (const code of MCP_ERROR_CODES) {
			const envelope = errorEnvelope(code, { message: "x" });
			expect(envelope.docs.startsWith("https://docs.devicesdk.com/")).toBe(
				true,
			);
			expect(typeof envelope.retryable).toBe("boolean");
			expect(envelope.hint.length).toBeGreaterThan(10);
		}
	});

	test("every code has a docs page under apps/docs/src/content/docs/errors", () => {
		for (const code of MCP_ERROR_CODES) {
			const page = ERROR_PAGE_ALIASES[code] ?? code;
			expect(
				existsSync(join(ERRORS_DOCS_DIR, `${page}.md`)),
				`${code} needs a docs page at apps/docs/src/content/docs/errors/${page}.md`,
			).toBe(true);
			expect(errorEnvelope(code, { message: "x" }).docs).toContain(
				`/errors/${page}/`,
			);
		}
	});
});

describe("tool result envelope", () => {
	test("success puts the REST body in structuredContent and mirrors it as text", () => {
		const body = { success: true, result: { items: [] } };
		const result = toolResultFromLoopback({ status: 200, body });
		expect(result.isError).toBe(false);
		expect(result.structuredContent).toEqual(body);
		expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual(body);
	});

	test("failure puts the envelope in structuredContent and sets isError", () => {
		const result = toolResultFromLoopback({
			status: 404,
			body: { success: false, error: "Project not found" },
		});
		expect(result.isError).toBe(true);
		const structured = result.structuredContent as {
			success: boolean;
			error: { code: string; docs: string; hint: string };
		};
		expect(structured.success).toBe(false);
		expect(structured.error.code).toBe("not_found");
		expect(structured.error.hint.length).toBeGreaterThan(10);
		expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual(
			result.structuredContent,
		);
	});

	test("errorResult and successResult agree on isError", () => {
		expect(
			errorResult(errorEnvelope("rate_limited", { message: "slow down" }))
				.isError,
		).toBe(true);
		expect(successResult({ success: true, result: 1 }).isError).toBe(false);
		expect(successResult(undefined).isError).toBe(true);
	});
});
