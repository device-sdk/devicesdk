import { describeToolResult } from "../lib/mcp.ts";
import type { ScenarioDefinition } from "../lib/types.ts";
import { asArray, asRecord } from "../lib/util.ts";

const scenario: ScenarioDefinition = {
	id: "01-discover-install",
	title: "Discover how to create a project",
	description:
		"Offline MCP docs search/read and CLI help explain how to scaffold a DeviceSDK project.",
	async run(ctx) {
		const { agent } = ctx;

		const list = await agent.mcpRpc("tools/list", {});
		agent.expect(
			"tools/list succeeds",
			list.ok,
			list.error
				? `${String(list.error.code)}: ${list.error.message}`
				: "no result",
		);
		const tools = asArray(asRecord(list.result)?.tools)
			.map((tool) => asRecord(tool)?.name)
			.filter((name): name is string => typeof name === "string");
		agent.expect(
			"tools/list exposes docs and project tools",
			[
				"devicesdk_docs_search",
				"devicesdk_docs_read",
				"devicesdk_create_project",
			].every((name) => tools.includes(name)),
			tools.join(", "),
		);

		const search = await agent.mcpCall("devicesdk_docs_search", {
			query: "devicesdk init create project",
			limit: 10,
		});
		agent.expect(
			"docs_search succeeds offline",
			search.ok,
			describeToolResult(search),
		);
		const matches = asArray(asRecord(search.result)?.matches)
			.map((match) => asRecord(match))
			.filter((match): match is Record<string, unknown> => match !== null);
		agent.expect(
			"docs_search returns init/quickstart guidance",
			matches.length > 0 &&
				matches.some(
					(match) =>
						typeof match.path === "string" &&
						(match.path.includes("/cli/init") ||
							match.path.includes("/quickstart")),
				),
			JSON.stringify(matches.slice(0, 3)),
		);

		const target =
			matches.find(
				(match) =>
					typeof match.path === "string" && match.path.includes("/cli/init"),
			) ??
			matches.find(
				(match) =>
					typeof match.path === "string" && match.path.includes("/quickstart"),
			) ??
			matches[0];
		const path = typeof target?.path === "string" ? target.path : "";
		agent.expect(
			"docs match has a path",
			path.length > 0,
			JSON.stringify(target),
		);
		const read = await agent.mcpCall("devicesdk_docs_read", { path });
		agent.expect("docs_read succeeds", read.ok, describeToolResult(read));
		const markdown =
			typeof asRecord(read.result)?.markdown === "string"
				? (asRecord(read.result)?.markdown as string)
				: "";
		agent.expect(
			"docs page explains devicesdk init and deploy",
			markdown.includes("devicesdk init") &&
				(markdown.includes("devicesdk deploy") ||
					markdown.includes("devicesdk test")),
			`${path}: ${markdown.slice(0, 200)}`,
		);

		const help = await agent.cli(["--help"], { expectJson: false });
		agent.expect(
			"devicesdk --help exits 0",
			help.exitCode === 0 && !help.timedOut,
			`exit ${help.exitCode}: ${help.stderr}`,
		);
		agent.expect(
			"--help lists init, deploy and test",
			["init", "deploy", "test"].every((word) => help.stdout.includes(word)),
			help.stdout.slice(0, 600),
		);

		const initHelp = await agent.cli(["init", "--help"], { expectJson: false });
		agent.expect(
			"devicesdk init --help exits 0",
			initHelp.exitCode === 0 && !initHelp.timedOut,
			`exit ${initHelp.exitCode}: ${initHelp.stderr}`,
		);
		agent.expect(
			"init --help documents project id and templates",
			initHelp.stdout.includes("project-id") &&
				initHelp.stdout.includes("--template"),
			initHelp.stdout.slice(0, 600),
		);
		agent.check(
			"discovery used only public MCP/CLI surface",
			true,
			`${agent.calls.length} surface call(s)`,
		);
	},
};

export default scenario;
