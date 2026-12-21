import { asRecord, isRecord } from "./util.ts";

export interface McpErrorShape {
	code: string;
	message: string;
	hint?: string;
	docs?: string;
	retryable?: boolean;
	details?: unknown;
}

export interface McpProtocolError {
	code: number | string;
	message: string;
}

export interface McpToolResult {
	ok: boolean;
	isError: boolean;
	structured: Record<string, unknown>;
	result: unknown;
	error: McpErrorShape | null;
	protocolError: McpProtocolError | null;
	httpStatus: number;
	raw: unknown;
}

export interface McpRpcResult {
	ok: boolean;
	result: unknown;
	error: McpProtocolError | null;
	httpStatus: number;
	raw: unknown;
}

function parseErrorShape(value: unknown): McpErrorShape {
	const rec = asRecord(value);
	if (!rec) {
		return {
			code: "unknown_error",
			message: String(value ?? "Unknown MCP error"),
		};
	}
	return {
		code: typeof rec.code === "string" ? rec.code : "unknown_error",
		message:
			typeof rec.message === "string"
				? rec.message
				: typeof rec.error === "string"
					? rec.error
					: "Unknown MCP error",
		...(typeof rec.hint === "string" ? { hint: rec.hint } : {}),
		...(typeof rec.docs === "string" ? { docs: rec.docs } : {}),
		...(typeof rec.retryable === "boolean" ? { retryable: rec.retryable } : {}),
		...(rec.details !== undefined ? { details: rec.details } : {}),
	};
}

function parseProtocolError(value: unknown): McpProtocolError | null {
	const rec = asRecord(value);
	if (!rec) return null;
	const code = rec.code;
	const message =
		typeof rec.message === "string" ? rec.message : "Unknown JSON-RPC error";
	if (typeof code === "number" || typeof code === "string") {
		return { code, message };
	}
	return { code: "unknown", message };
}

function parseStructuredContent(
	result: Record<string, unknown> | null,
): Record<string, unknown> {
	const direct = asRecord(result?.structuredContent);
	if (direct) return direct;
	const content = Array.isArray(result?.content) ? result.content : [];
	for (const item of content) {
		const rec = asRecord(item);
		if (rec && typeof rec.text === "string") {
			try {
				const parsed: unknown = JSON.parse(rec.text);
				const obj = asRecord(parsed);
				if (obj) return obj;
			} catch {
				// Not JSON; fall through to the next content item.
			}
		}
	}
	return {};
}

export class McpClient {
	private nextId = 1;

	constructor(
		private readonly baseUrl: string,
		private readonly token: string,
	) {}

	async rpc(method: string, params: unknown): Promise<McpRpcResult> {
		let res: Response;
		try {
			res = await fetch(`${this.baseUrl}/mcp`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					authorization: `Bearer ${this.token}`,
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: this.nextId++,
					method,
					params,
				}),
			});
		} catch (error) {
			return {
				ok: false,
				result: null,
				error: {
					code: "network_error",
					message: error instanceof Error ? error.message : String(error),
				},
				httpStatus: 0,
				raw: null,
			};
		}

		const text = await res.text();
		let parsed: unknown = null;
		try {
			parsed = text ? JSON.parse(text) : null;
		} catch {
			parsed = null;
		}
		const body = asRecord(parsed);
		const rpcError = parseProtocolError(body?.error);
		if (!res.ok || rpcError) {
			return {
				ok: false,
				result: null,
				error: rpcError ?? {
					code: `http_${res.status}`,
					message: text.slice(0, 500) || res.statusText,
				},
				httpStatus: res.status,
				raw: parsed ?? text,
			};
		}
		return {
			ok: true,
			result: body?.result ?? null,
			error: null,
			httpStatus: res.status,
			raw: parsed,
		};
	}

	async callTool(
		name: string,
		args: Record<string, unknown>,
	): Promise<McpToolResult> {
		const rpc = await this.rpc("tools/call", { name, arguments: args });
		const result = asRecord(rpc.result);
		const structured = parseStructuredContent(result);
		const isError = result?.isError === true || structured.success === false;
		const error = isError
			? structured.error !== undefined
				? parseErrorShape(structured.error)
				: rpc.error
					? {
							code: String(rpc.error.code),
							message: rpc.error.message,
						}
					: { code: "tool_error", message: "Tool reported an error" }
			: null;
		const ok =
			rpc.ok &&
			!isError &&
			(structured.success === undefined || structured.success === true);
		if (!ok && rpc.error && !error) {
			return {
				ok: false,
				isError: true,
				structured,
				result: structured.result,
				error: {
					code: String(rpc.error.code),
					message: rpc.error.message,
				},
				protocolError: rpc.error,
				httpStatus: rpc.httpStatus,
				raw: rpc.raw,
			};
		}
		return {
			ok,
			isError,
			structured,
			result: structured.result,
			error: ok ? null : error,
			protocolError: rpc.error,
			httpStatus: rpc.httpStatus,
			raw: rpc.raw,
		};
	}
}

export function describeToolResult(result: McpToolResult): string {
	if (result.ok) return "ok";
	if (result.error) {
		const hint = result.error.hint ? ` | hint: ${result.error.hint}` : "";
		const docs = result.error.docs ? ` | docs: ${result.error.docs}` : "";
		return `${result.error.code}: ${result.error.message}${hint}${docs}`;
	}
	if (result.protocolError) {
		return `protocol error ${String(result.protocolError.code)}: ${result.protocolError.message}`;
	}
	return isRecord(result.structured)
		? `tool failed: ${JSON.stringify(result.structured).slice(0, 500)}`
		: "tool failed";
}
