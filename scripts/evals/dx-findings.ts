import type { DxFinding } from "./lib/types.ts";

/**
 * DX findings discovered and tracked by the agent evaluation harness.
 * Keep this list in sync with the PR description: each fixed finding must
 * have a small regression test, and anything touching protected MCP files
 * while mcp-dryrun-binding is not merged stays `pending`.
 */
export const DX_FINDINGS: DxFinding[] = [
	{
		id: "init-no-git-flag",
		status: "fixed",
		scenarioIds: ["02-create-project"],
		summary:
			"`devicesdk init --no-git` did not skip git init through the real CLI: Commander exposes the negated flag as `git: false`, while init checked `options.noGit` (only tests passed that). Accept both shapes and cover the Commander shape with a unit test.",
		files: [
			"packages/cli/src/index.ts",
			"packages/cli/src/commands/init.ts",
			"packages/cli/src/commands/init.test.ts",
		],
	},
	{
		id: "init-no-install",
		status: "fixed",
		scenarioIds: ["02-create-project", "04-test-script"],
		summary:
			"`devicesdk init` always ran a package-manager install, which blocks offline/CI scaffolding. Add `--no-install`, report `installSkipped: true` / `dependenciesInstalled: false` in JSON, and document it.",
		files: [
			"packages/cli/src/index.ts",
			"packages/cli/src/commands/init.ts",
			"packages/cli/src/commands/init.test.ts",
			"apps/docs/src/content/docs/cli/init.md",
		],
	},
	{
		id: "backup-passphrase-json-error",
		status: "fixed",
		scenarioIds: ["07-recover-rollback"],
		summary:
			"`devicesdk backup create --json` on a server with OTA signing keys crashed through the global boundary as human stderr (`Unexpected error`, no JSON envelope) because the boundary ignored the per-command `--json` flag and backupCreate only caught `backup_in_progress`. Catch every DeviceSDKApiError with a structured code/hint (`passphrase_required` -> `--passphrase-file`) and propagate the router's `--json` flag to error handlers; align the CLI help text.",
		files: [
			"packages/cli/src/output.ts",
			"packages/cli/src/index.ts",
			"packages/cli/src/commands/backup.ts",
			"packages/cli/src/commands/backup.test.ts",
			"packages/cli/src/output.test.ts",
			"apps/docs/src/content/docs/cli/backup.md",
		],
	},
	{
		id: "logs-json-envelope-docs",
		status: "fixed",
		scenarioIds: ["06-debug-runtime-error"],
		summary:
			"`devicesdk logs --json` help and docs described a stale `{ success, result }` payload and polling tail, while the command emits the standard `{ ok, command, data }` envelope over the watcher WebSocket. Align the help text, comments and `cli/logs.md`, with a JSON-envelope regression test.",
		files: [
			"packages/cli/src/index.ts",
			"packages/cli/src/commands/logs.ts",
			"packages/cli/src/commands/logs.test.ts",
			"apps/docs/src/content/docs/cli/logs.md",
		],
	},
];
