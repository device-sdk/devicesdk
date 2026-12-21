import { existsSync } from "node:fs";
import { join } from "node:path";
import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const scenario: ScenarioDefinition = {
	id: "02-create-project",
	title: "Create a project from the CLI and register a device",
	description:
		"devicesdk init --json scaffolds files offline and creates the project on the server; MCP lists it and creates a device.",
	async run(ctx) {
		const { agent } = ctx;
		const projectId = "eval-scaffold";
		const init = await agent.cli([
			"init",
			projectId,
			"--template",
			"basic",
			"--no-git",
			"--no-install",
			"--yes",
			"--json",
		]);
		agent.expect(
			"init --json exits 0 with ok envelope",
			init.ok && init.envelope?.ok === true && init.envelope.command === "init",
			`exit ${init.exitCode}, envelope ${JSON.stringify(init.envelope)}, stderr ${init.stderr}`,
		);
		const data = asRecord(init.envelope?.data) ?? {};
		agent.expect(
			"init reports project id, directory and offline install",
			data.projectId === projectId &&
				typeof data.projectDir === "string" &&
				data.dependenciesInstalled === false,
			JSON.stringify(data),
		);
		const files = asArray(data.files).filter(
			(file): file is string => typeof file === "string",
		);
		agent.expect(
			"init reports scaffolded files",
			["devicesdk.ts", "AGENTS.md", ".mcp.json", "opencode.json"].every(
				(name) => files.includes(name),
			),
			files.join(", "),
		);
		const projectDir = join(ctx.workspace, projectId);
		agent.expect(
			"scaffold exists on disk",
			[
				"devicesdk.ts",
				"AGENTS.md",
				".mcp.json",
				"opencode.json",
				"tests/device.scenario.json",
			].every((file) => existsSync(join(projectDir, file))),
			projectDir,
		);
		agent.expect(
			"--no-git skipped creating a git repository",
			!existsSync(join(projectDir, ".git")),
			projectDir,
		);

		const projects = await agent.mcpCall("devicesdk_list_projects", {});
		agent.expect(
			"list_projects succeeds",
			projects.ok,
			describeToolResult(projects),
		);
		const items = asArray(asRecord(projects.result)?.items);
		const slugs = items
			.map((item) => asRecord(item)?.project_slug)
			.filter((slug): slug is string => typeof slug === "string");
		agent.expect(
			"project created by init is visible through MCP",
			slugs.includes(projectId),
			slugs.join(", "),
		);

		const created = await agent.mcpCall("devicesdk_create_device", {
			projectId,
			deviceId: "device",
			name: "Main Device",
		});
		agent.expect(
			"create_device succeeds on the init project",
			created.ok,
			describeToolResult(created),
		);
		const deviceRow = asRecord(created.result);
		agent.expect(
			"create_device returns the device slug",
			deviceRow?.device_id === "device",
			JSON.stringify(created.result),
		);
	},
};

export default scenario;
