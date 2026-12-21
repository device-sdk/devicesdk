import { type CliResult, cliCallName, runCli } from "./cli.ts";
import {
	describeToolResult,
	McpClient,
	type McpRpcResult,
	type McpToolResult,
} from "./mcp.ts";
import type {
	CallKind,
	CallRecord,
	CheckResult,
	Intervention,
} from "./types.ts";
import { tailText } from "./util.ts";

export class EvalAssertionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EvalAssertionError";
	}
}

export interface AgentSurfaceOptions {
	baseUrl: string;
	token: string;
	cliEntry: string;
	nodeBinary: string;
	workspace: string;
	env: Record<string, string>;
}

export class AgentSurface {
	readonly calls: CallRecord[] = [];
	readonly interventions: Intervention[] = [];
	readonly checks: CheckResult[] = [];
	private readonly mcp: McpClient;

	constructor(private readonly options: AgentSurfaceOptions) {
		this.mcp = new McpClient(options.baseUrl, options.token);
	}

	private record(
		kind: CallKind,
		name: string,
		ok: boolean,
		startedAt: number,
	): void {
		this.calls.push({
			kind,
			name,
			ok,
			durationMs: Date.now() - startedAt,
		});
	}

	async mcpCall(
		name: string,
		args: Record<string, unknown>,
	): Promise<McpToolResult> {
		const startedAt = Date.now();
		const result = await this.mcp.callTool(name, args);
		this.record("mcp", name, result.ok, startedAt);
		return result;
	}

	async mcpRpc(method: string, params: unknown): Promise<McpRpcResult> {
		const startedAt = Date.now();
		const result = await this.mcp.rpc(method, params);
		this.record("mcp", `rpc:${method}`, result.ok, startedAt);
		return result;
	}

	async cli(
		args: string[],
		opts: {
			cwd?: string;
			env?: Record<string, string>;
			timeoutMs?: number;
			expectJson?: boolean;
		} = {},
	): Promise<CliResult> {
		const startedAt = Date.now();
		const result = await runCli({
			cliEntry: this.options.cliEntry,
			nodeBinary: this.options.nodeBinary,
			args,
			cwd: opts.cwd ?? this.options.workspace,
			env: { ...this.options.env, ...(opts.env ?? {}) },
			timeoutMs: opts.timeoutMs,
			expectJson: opts.expectJson,
		});
		this.record("cli", cliCallName(args), result.ok, startedAt);
		return result;
	}

	noteIntervention(step: string, reason: string): void {
		this.interventions.push({ step, reason });
	}

	check(name: string, condition: unknown, detail?: string): void {
		const ok = Boolean(condition);
		this.checks.push({
			name,
			ok,
			...(detail && !ok ? { detail: tailText(detail, 1_000) } : {}),
		});
	}

	expect(name: string, condition: unknown, detail?: string): void {
		const ok = Boolean(condition);
		this.check(name, ok, detail);
		if (!ok) {
			throw new EvalAssertionError(
				`${name}${detail ? `: ${tailText(detail, 1_500)}` : ""}`,
			);
		}
	}

	expectMcpOk(name: string, result: McpToolResult): void {
		this.expect(name, result.ok, describeToolResult(result));
	}
}
