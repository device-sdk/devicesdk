import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmationPlan } from "./actionPlans";
import type { ToolName } from "./catalog";
import { planTokenParam, type ToolHelpers } from "./toolHelpers";

/** Input fields of a tool that always needs a confirmed plan. */
export const planControls = {
	dry_run: z
		.boolean()
		.optional()
		.describe("Return the plan instead of running."),
	confirm: z
		.boolean()
		.optional()
		.describe(
			"Required to run, together with the plan_token from the plan. A UX guard; the token scope is the control.",
		),
	plan_token: planTokenParam,
};

export interface PlanControls {
	dry_run?: boolean;
	confirm?: boolean;
	plan_token?: string;
}

/**
 * Plan step of a tool that always needs confirmation. Returns the plan or the
 * refusal to answer with, or null when the caller confirmed this exact action.
 */
export async function planGate(
	helpers: Pick<ToolHelpers, "issuePlanToken" | "requirePlanToken">,
	tool: ToolName,
	controls: PlanControls,
	action: {
		/** The arguments of the action, without the control fields. */
		args: Record<string, unknown>;
		/** What must not change between the plan and the confirmation. */
		state: unknown;
		effects: string[];
		plan?: Record<string, unknown>;
		validation?: Record<string, unknown>;
	},
): Promise<CallToolResult | null> {
	if (controls.confirm === true && controls.dry_run !== true) {
		return helpers.requirePlanToken(
			tool,
			action.args,
			action.state,
			controls.plan_token,
		);
	}
	return confirmationPlan({
		tool,
		plan: { ...action.args, ...action.plan, effects: action.effects },
		validation: action.validation,
		dryRun: controls.dry_run === true,
		planToken: await helpers.issuePlanToken(tool, action.args, action.state),
		howToConfirm: `Show this plan to the user, then call ${tool} again with the same arguments, confirm: true and the plan_token from this plan.`,
	});
}
