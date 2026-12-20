import { describe, expect, test } from "bun:test";
import {
	legacySseToJson,
	MCP_MAX_LEGACY_RESPONSE_BYTES,
} from "../../src/mcp/route";

describe("legacySseToJson response handling", () => {
	test("reconstructs a Response from the consumed text when no JSON messages exist", async () => {
		const original = ": keepalive\n\nevent: other\ndata: not-json\n\n";
		const res = new Response(original, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});
		const converted = await legacySseToJson(res);
		expect(converted.status).toBe(200);
		expect(converted.headers.get("content-type")).toContain(
			"text/event-stream",
		);
		expect(await converted.text()).toBe(original);
	});

	test("rejects a declared Content-Length over the response cap", async () => {
		const res = new Response("data: {}\n\n", {
			status: 200,
			headers: {
				"content-type": "text/event-stream",
				"content-length": String(MCP_MAX_LEGACY_RESPONSE_BYTES + 1),
			},
		});
		const converted = await legacySseToJson(res);
		expect(converted.status).toBe(500);
		const body = (await converted.json()) as {
			error?: { code?: number; message?: string };
		};
		expect(body.error?.code).toBe(-32000);
		expect(body.error?.message).toContain("JSON buffer limit");
	});

	test("cuts an unchunked-length SSE stream at the response cap and cancels it", async () => {
		let chunksPulled = 0;
		let cancelled = false;
		const chunk = new TextEncoder().encode(
			`data: ${JSON.stringify({ pad: "x".repeat(64 * 1024) })}\n\n`,
		);
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				chunksPulled++;
				controller.enqueue(chunk);
			},
			cancel() {
				cancelled = true;
			},
		});
		const converted = await legacySseToJson(
			new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			}),
		);
		expect(converted.status).toBe(500);
		const body = (await converted.json()) as {
			error?: { code?: number; message?: string };
		};
		expect(body.error?.code).toBe(-32000);
		expect(cancelled).toBe(true);
		// 8 MiB cap / ~64 KiB chunks: it stops just past the cap, not at EOF.
		expect(chunksPulled).toBeLessThan(140);
	});
});
