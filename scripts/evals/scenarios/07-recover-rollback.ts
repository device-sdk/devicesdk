import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createProjectAndDevice, mcpPlanAndConfirm } from "../lib/flows.ts";
import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

function scriptFor(marker: string): string {
	return `export class RecoverEntry {
	constructor(_ctx, env) { this.env = env; }
	async onDeviceConnect() {
		console.log(${JSON.stringify(marker)});
		await this.env.DEVICE.kv.put("recover_marker", ${JSON.stringify(marker)});
	}
}
`;
}

const V1_MARKER = "recover-v1-connected";
const V2_MARKER = "recover-v2-connected";

const scenario: ScenarioDefinition = {
	id: "07-recover-rollback",
	title: "Recover with rollback and a server backup",
	description:
		"Deploy v1 and v2 to a connected simulated device, roll back to v1 with the CLI, verify the active version, then check the passphrase_required refusal and create/list an encrypted backup with the CLI.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-recover";
		const deviceId = "device";
		await createProjectAndDevice(agent, projectId, deviceId);

		const v1Flow = await mcpPlanAndConfirm(agent, "devicesdk_upload_script", {
			projectId,
			deviceId,
			script: scriptFor(V1_MARKER),
			entrypoint: "RecoverEntry",
			message: "v1 good",
		});
		const v1Id =
			typeof v1Flow.confirmed.version_id === "string"
				? v1Flow.confirmed.version_id
				: "";
		agent.expect(
			"v1 deploy returned a version id",
			v1Id.length > 0,
			JSON.stringify(v1Flow.confirmed),
		);

		const device = await ctx.startDevice(projectId, deviceId);
		await device.waitForConnection(1);
		await ctx.waitForDeviceStatus(
			projectId,
			deviceId,
			(status) =>
				status.connected === true && status.current_version_id === v1Id,
			"device connected on v1",
		);
		await ctx.waitForDeviceLog(projectId, deviceId, V1_MARKER);

		const v2Flow = await mcpPlanAndConfirm(agent, "devicesdk_upload_script", {
			projectId,
			deviceId,
			script: scriptFor(V2_MARKER),
			entrypoint: "RecoverEntry",
			message: "v2 regression",
		});
		const v2Id =
			typeof v2Flow.confirmed.version_id === "string"
				? v2Flow.confirmed.version_id
				: "";
		agent.expect(
			"v2 deploy stored a new version and rebooted the device",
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
		await ctx.waitForDeviceLog(projectId, deviceId, V2_MARKER);

		const rollback = await agent.cli([
			"rollback",
			deviceId,
			"--project",
			projectId,
			"--json",
		]);
		agent.expect(
			"rollback --json succeeds",
			rollback.ok &&
				rollback.envelope?.ok === true &&
				rollback.envelope.command === "rollback",
			`exit ${rollback.exitCode}, envelope ${JSON.stringify(rollback.envelope)}, stderr ${rollback.stderr}`,
		);
		const rollbackData = asRecord(rollback.envelope?.data) ?? {};
		agent.expect(
			"rollback activated the previous version",
			rollbackData.versionId === v1Id &&
				rollbackData.previousVersionId === v2Id &&
				rollbackData.projectId === projectId &&
				rollbackData.deviceId === deviceId,
			JSON.stringify(rollbackData),
		);
		await device.waitForConnection(3);
		await ctx.waitForDeviceStatus(
			projectId,
			deviceId,
			(status) =>
				status.connected === true && status.current_version_id === v1Id,
			"device reconnected on v1 after rollback",
		);

		const current = await agent.mcpCall("devicesdk_get_script_version", {
			projectId,
			deviceId,
		});
		agent.expect(
			"current script is v1 again",
			current.ok &&
				asRecord(current.result)?.version_id === v1Id &&
				typeof asRecord(current.result)?.script === "string" &&
				(asRecord(current.result)?.script as string).includes(V1_MARKER),
			current.ok
				? JSON.stringify(current.result).slice(0, 600)
				: describeToolResult(current),
		);

		const refused = await agent.cli([
			"backup",
			"create",
			"--note",
			"agent-evals recovery",
			"--json",
		]);
		const refusalEnvelope = asRecord(refused.envelope);
		const refusalError = asRecord(refusalEnvelope?.error);
		agent.expect(
			"backup create without passphrase returns structured passphrase_required JSON error",
			refused.exitCode !== 0 &&
				refusalEnvelope?.ok === false &&
				refusalEnvelope.command === "backup create" &&
				refusalError?.code === "passphrase_required" &&
				typeof refusalError.hint === "string" &&
				refusalError.hint.includes("--passphrase-file") &&
				refused.parseErrors === 0,
			`exit ${refused.exitCode}, envelope ${JSON.stringify(refused.envelope)}, stderr ${refused.stderr}`,
		);

		const passphraseFile = join(ctx.workspace, "backup-passphrase.txt");
		writeFileSync(passphraseFile, "eval-backup-passphrase-123\n", {
			mode: 0o600,
		});
		const backupCreate = await agent.cli([
			"backup",
			"create",
			"--passphrase-file",
			passphraseFile,
			"--note",
			"agent-evals recovery",
			"--json",
		]);
		agent.expect(
			"backup create --passphrase-file --json succeeds",
			backupCreate.ok &&
				backupCreate.envelope?.ok === true &&
				backupCreate.envelope.command === "backup create",
			`exit ${backupCreate.exitCode}, envelope ${JSON.stringify(backupCreate.envelope)}, stderr ${backupCreate.stderr}`,
		);
		const backup = asRecord(asRecord(backupCreate.envelope?.data)?.backup);
		agent.expect(
			"backup create returns encrypted archive metadata",
			typeof backup?.id === "string" &&
				typeof backup.sha256 === "string" &&
				backup.encrypted === true &&
				asRecord(backup.counts)?.projects === 1 &&
				asRecord(backup.counts)?.devices === 1 &&
				backup.note === "agent-evals recovery",
			JSON.stringify(backup).slice(0, 800),
		);

		const backupList = await agent.cli(["backup", "list", "--json"]);
		agent.expect(
			"backup list --json succeeds",
			backupList.ok &&
				backupList.envelope?.ok === true &&
				backupList.envelope.command === "backup list",
			`exit ${backupList.exitCode}, envelope ${JSON.stringify(backupList.envelope)}, stderr ${backupList.stderr}`,
		);
		const items = asArray(asRecord(backupList.envelope?.data)?.items)
			.map((item) => asRecord(item))
			.filter((item): item is Record<string, unknown> => item !== null);
		agent.expect(
			"backup list includes the created archive",
			items.some((item) => item.id === backup?.id),
			JSON.stringify(items).slice(0, 600),
		);
		agent.check(
			"restore stayed out of scope for this online scenario",
			true,
			"restore is an offline operator command (bun run restore); covered by server e2e restore-drill, not by an online MCP/CLI agent",
		);
	},
};

export default scenario;
