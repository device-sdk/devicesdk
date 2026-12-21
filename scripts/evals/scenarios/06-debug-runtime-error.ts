import { createProjectAndDevice, mcpPlanAndConfirm } from "../lib/flows.ts";
import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const BUG_MARKER =
	"calibration failed: missing SENSOR_OFFSET for sensor SENSOR_42";

const BROKEN_SCRIPT = `export class BrokenRuntime {
	constructor(_ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log("script-started");
		throw new Error(${JSON.stringify(BUG_MARKER)});
	}
}
`;

const scenario: ScenarioDefinition = {
	id: "06-debug-runtime-error",
	title: "Diagnose a runtime script error through status/logs/MCP",
	description:
		"A device script throws in onDeviceConnect; the scripted agent finds the root cause from MCP diagnostics/logs and CLI logs --json.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-debug";
		const deviceId = "device";
		await createProjectAndDevice(agent, projectId, deviceId);

		await mcpPlanAndConfirm(agent, "devicesdk_upload_script", {
			projectId,
			deviceId,
			script: BROKEN_SCRIPT,
			entrypoint: "BrokenRuntime",
			message: "inject runtime error",
		});

		const device = await ctx.startDevice(projectId, deviceId);
		await device.waitForConnection(1);
		await ctx.waitForDeviceStatus(
			projectId,
			deviceId,
			(status) => {
				const lastError = asRecord(status.last_error);
				return (
					typeof lastError?.message === "string" &&
					lastError.message.includes("SENSOR_OFFSET")
				);
			},
			"runtime error recorded on the device",
		);

		const diagnostics = await agent.mcpCall("devicesdk_diagnostics", {
			projectId,
			deviceId,
		});
		agent.expect(
			"devicesdk_diagnostics succeeds",
			diagnostics.ok,
			describeToolResult(diagnostics),
		);
		const diag = asRecord(diagnostics.result) ?? {};
		const lastError = asRecord(diag.last_error);
		agent.expect(
			"diagnostics exposes the root cause in last_error",
			typeof lastError?.message === "string" &&
				lastError.message.includes(BUG_MARKER) &&
				typeof lastError.kind === "string" &&
				lastError.kind.length > 0,
			JSON.stringify(lastError),
		);
		const recentErrors = asArray(diag.recent_errors)
			.map((entry) => asRecord(entry))
			.filter((entry): entry is Record<string, unknown> => entry !== null);
		agent.expect(
			"diagnostics recent_errors carries the error log line",
			recentErrors.some(
				(entry) =>
					typeof entry.message === "string" &&
					entry.message.includes("SENSOR_OFFSET"),
			),
			JSON.stringify(recentErrors).slice(0, 600),
		);
		agent.expect(
			"diagnostics names the failing hook",
			recentErrors.some(
				(entry) =>
					typeof entry.message === "string" &&
					/onDeviceConnect|\[load\]|connect/i.test(entry.message),
			) || /onDeviceConnect|\[load\]/i.test(String(lastError?.message ?? "")),
			JSON.stringify({ lastError, recentErrors }).slice(0, 600),
		);

		const logs = await agent.mcpCall("devicesdk_device_logs", {
			projectId,
			deviceId,
			level: "error",
			limit: 10,
		});
		agent.expect(
			"device_logs returns the error entry",
			logs.ok &&
				asArray(asRecord(logs.result)?.logs).some(
					(entry) =>
						typeof asRecord(entry)?.message === "string" &&
						(asRecord(entry)?.message as string).includes(BUG_MARKER),
				),
			logs.ok
				? JSON.stringify(logs.result).slice(0, 800)
				: describeToolResult(logs),
		);

		const cliLogs = await agent.cli([
			"logs",
			projectId,
			deviceId,
			"--level",
			"error",
			"--lines",
			"10",
			"--json",
		]);
		agent.expect(
			"CLI logs --json succeeds with standard envelope",
			cliLogs.ok &&
				cliLogs.envelope?.ok === true &&
				cliLogs.envelope.command === "logs",
			`exit ${cliLogs.exitCode}, envelope ${JSON.stringify(cliLogs.envelope)}, stderr ${cliLogs.stderr}`,
		);
		const cliData = asRecord(cliLogs.envelope?.data) ?? {};
		agent.expect(
			"CLI logs --json contains the error entry",
			asArray(cliData.entries).some(
				(entry) =>
					typeof asRecord(entry)?.message === "string" &&
					(asRecord(entry)?.message as string).includes(BUG_MARKER),
			),
			JSON.stringify(cliData).slice(0, 800),
		);
		agent.check(
			"root cause found without leaving the public surface",
			true,
			"diagnostics + device_logs + CLI logs all carried the thrown message, kind and hook",
		);
	},
};

export default scenario;
