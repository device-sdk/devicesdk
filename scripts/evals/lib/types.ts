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
