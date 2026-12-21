export type CallKind = "mcp" | "cli";

export interface CallRecord {
	kind: CallKind;
	name: string;
	ok: boolean;
	durationMs: number;
}

export interface Intervention {
	step: string;
	reason: string;
}

export interface CheckResult {
	name: string;
	ok: boolean;
	detail?: string;
}

export interface Precondition {
	/** Stable short id for the setup step. */
	step: string;
	/** What the harness or scripted agent actually did. */
	reason: string;
	/** What a real agent would need from a human or operator instead. */
	realAgentEquivalent: string;
	performedBy: "fixture" | "agent";
	/** True when the action is one of the counted MCP/CLI calls. */
	countedInCalls: boolean;
}

export interface PreconditionsReport {
	/** Provisioned by the harness before the scripted agent acts. */
	fixture: Precondition[];
	/** Setup actions performed by the scripted agent and counted in calls. */
	agent: Precondition[];
}

export interface ScenarioReport {
	id: string;
	title: string;
	description: string;
	success: boolean;
	calls: {
		total: number;
		mcp: number;
		cli: number;
		details: CallRecord[];
	};
	humanInterventions: {
		count: number;
		items: Intervention[];
	};
	preconditions: PreconditionsReport;
	durationMs: number;
	checks: CheckResult[];
	error: string | null;
}

export interface ScenarioContextLike {
	agent: import("./agent.ts").AgentSurface;
	workspace: string;
}

export interface ScenarioDefinition {
	id: string;
	title: string;
	description: string;
	run: (ctx: import("./context.ts").ScenarioContext) => Promise<void>;
}

export interface DxFinding {
	id: string;
	status: "fixed" | "pending";
	scenarioIds: string[];
	summary: string;
	files?: string[];
}
