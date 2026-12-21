import type { AgentSurface } from "./agent.ts";
import { describeToolResult, type McpToolResult } from "./mcp.ts";
import { asRecord } from "./util.ts";

export async function createProjectAndDevice(
	agent: AgentSurface,
	projectId: string,
	deviceId: string,
): Promise<void> {
	const project = await agent.mcpCall("devicesdk_create_project", {
		projectSlug: projectId,
		name: projectId,
	});
	agent.expect(
		`create project ${projectId}`,
		project.ok,
		describeToolResult(project),
	);
	const device = await agent.mcpCall("devicesdk_create_device", {
		projectId,
		deviceId,
		name: deviceId,
	});
	agent.expect(
		`create device ${projectId}/${deviceId}`,
		device.ok,
		describeToolResult(device),
	);
	const created = asRecord(device.result);
	agent.expect(
		"create_device returns the device slug",
		created?.device_id === deviceId,
		JSON.stringify(device.result),
	);
}

export interface PlanDeployResult {
	plan: Record<string, unknown>;
	confirmed: Record<string, unknown>;
	usedPlanToken: boolean;
}

/**
 * Runs the MCP plan -> confirm flow for a mutating tool. If the plan response
 * includes `plan_token` (mcp-dryrun-binding / main after merge), the confirm
 * call sends it; before that branch lands the field is absent and confirm
 * works without it, so the same scenario works on both revisions.
 */
export async function mcpPlanAndConfirm(
	agent: AgentSurface,
	tool:
		| "devicesdk_upload_script"
		| "devicesdk_deploy_version"
		| "devicesdk_deploy_batch",
	baseArgs: Record<string, unknown>,
): Promise<PlanDeployResult> {
	const planCall = await agent.mcpCall(tool, { ...baseArgs, dry_run: true });
	agent.expect(
		`${tool} dry_run succeeds`,
		planCall.ok,
		describeToolResult(planCall),
	);
	const plan = asRecord(planCall.result);
	agent.expect(
		`${tool} dry_run returns a plan`,
		plan !== null &&
			plan.executed === false &&
			typeof plan.requires_confirmation === "boolean" &&
			typeof plan.how_to_confirm === "string",
		JSON.stringify(planCall.result),
	);
	const planToken =
		typeof plan?.plan_token === "string" && plan.plan_token.length > 0
			? plan.plan_token
			: undefined;
	const confirmArgs: Record<string, unknown> = {
		...baseArgs,
		confirm: true,
	};
	if (planToken) confirmArgs.plan_token = planToken;
	const confirmedCall = await agent.mcpCall(tool, confirmArgs);
	agent.expect(
		`${tool} confirm succeeds`,
		confirmedCall.ok,
		describeToolResult(confirmedCall),
	);
	const confirmed = asRecord(confirmedCall.result);
	agent.expect(
		`${tool} confirm returns result data`,
		confirmed !== null,
		JSON.stringify(confirmedCall.result),
	);
	return {
		plan: plan ?? {},
		confirmed: confirmed ?? {},
		usedPlanToken: Boolean(planToken),
	};
}

export function mcpFailure(result: McpToolResult): string {
	return describeToolResult(result);
}
