import { createProjectAndDevice, mcpPlanAndConfirm } from "../lib/flows.ts";
import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const V1_SCRIPT = `export class DeployEntry {
	constructor(_ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log("deploy-v1-connected");
		await this.env.DEVICE.kv.put("deploy_marker", "v1");
	}
}
`;

const V2_SCRIPT = `export class DeployEntry {
	constructor(_ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log("deploy-v2-connected");
		await this.env.DEVICE.kv.put("deploy_marker", "v2");
	}
}
`;

const scenario: ScenarioDefinition = {
	id: "05-deploy-mcp",
	title: "Deploy to a connected simulated device with MCP dry_run/confirm",
	description:
		"Upload a baseline version, connect the device fixture, verify confirm without plan_token is refused with plan_token_required, then deploy v2 through dry_run -> confirm with the returned plan_token and verify status/logs.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-deploy";
		const deviceId = "device";
		await createProjectAndDevice(agent, projectId, deviceId);

		const v1Flow = await mcpPlanAndConfirm(agent, "devicesdk_upload_script", {
			projectId,
			deviceId,
			script: V1_SCRIPT,
			entrypoint: "DeployEntry",
			message: "v1 baseline",
		});
		const v1Id =
			typeof v1Flow.confirmed.version_id === "string"
				? v1Flow.confirmed.version_id
				: "";
		agent.expect(
			"v1 baseline deploy returned a version id",
			v1Id.length > 0,
			JSON.stringify(v1Flow.confirmed),
		);

		const device = await ctx.startDevice(projectId, deviceId);
		await device.waitForConnection(1);
		await ctx.waitForDeviceStatus(
			projectId,
			deviceId,
			(status) => status.connected === true,
			"device fixture connected",
		);
		await ctx.waitForDeviceLog(projectId, deviceId, "deploy-v1-connected");

		const statusBefore = await agent.mcpCall("devicesdk_device_status", {
			projectId,
			deviceId,
		});
		agent.expect(
			"device status shows connected before deploying v2",
			statusBefore.ok &&
				asRecord(statusBefore.result)?.connected === true &&
				asRecord(statusBefore.result)?.current_version_id === v1Id,
			statusBefore.ok
				? JSON.stringify(statusBefore.result)
				: describeToolResult(statusBefore),
		);

		const missingToken = await agent.mcpCall("devicesdk_upload_script", {
			projectId,
			deviceId,
			script: V2_SCRIPT,
			entrypoint: "DeployEntry",
			message: "v2 update",
			confirm: true,
		});
		agent.expect(
			"confirm without plan_token is refused with plan_token_required",
			!missingToken.ok &&
				missingToken.isError &&
				missingToken.error?.code === "plan_token_required" &&
				asRecord(missingToken.error?.details)?.reason === "missing",
			describeToolResult(missingToken),
		);

		const v2Flow = await mcpPlanAndConfirm(agent, "devicesdk_upload_script", {
			projectId,
			deviceId,
			script: V2_SCRIPT,
			entrypoint: "DeployEntry",
			message: "v2 update",
		});
		agent.expect(
			"dry_run plan validates the script and flags restart",
			asRecord(v2Flow.plan.validation)?.script_valid === true &&
				asRecord(v2Flow.plan.validation)?.device_connected === true &&
				asRecord(asRecord(v2Flow.plan.plan)?.device)?.deviceId === deviceId,
			JSON.stringify(v2Flow.plan),
		);
		const v2Id =
			typeof v2Flow.confirmed.version_id === "string"
				? v2Flow.confirmed.version_id
				: "";
		agent.expect(
			"v2 confirm stored a new version and rebooted the connected device",
			v2Id.length > 0 &&
				v2Id !== v1Id &&
				v2Flow.confirmed.device_rebooted === true,
			JSON.stringify(v2Flow.confirmed),
		);

		await device.waitForConnection(2);
		await ctx.waitForDeviceStatus(
			projectId,
			deviceId,
			(status) =>
				status.connected === true && status.current_version_id === v2Id,
			"device reconnected on v2",
		);
		await ctx.waitForDeviceLog(projectId, deviceId, "deploy-v2-connected");

		const statusAfter = await agent.mcpCall("devicesdk_device_status", {
			projectId,
			deviceId,
		});
		agent.expect(
			"device status shows connected on v2",
			statusAfter.ok &&
				asRecord(statusAfter.result)?.connected === true &&
				asRecord(statusAfter.result)?.current_version_id === v2Id,
			statusAfter.ok
				? JSON.stringify(statusAfter.result)
				: describeToolResult(statusAfter),
		);

		const logs = await agent.mcpCall("devicesdk_device_logs", {
			projectId,
			deviceId,
			limit: 20,
		});
		agent.expect(
			"device logs show the v2 script ran after reboot",
			logs.ok &&
				asArray(asRecord(logs.result)?.logs).some(
					(entry) =>
						asRecord(entry)
							?.message?.toString()
							.includes("deploy-v2-connected") === true,
				),
			logs.ok
				? JSON.stringify(logs.result).slice(0, 800)
				: describeToolResult(logs),
		);
	},
};

export default scenario;
