import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DX_FINDINGS } from "./dx-findings.ts";
import type { AgentSurface } from "./lib/agent.ts";
import { ScenarioContext } from "./lib/context.ts";
import {
	cliEntryPath,
	provisionAgentToken,
	REPO_ROOT,
	type RunningServer,
	resolveBun,
	resolveNode,
	startServer,
} from "./lib/server.ts";
import type {
	CallRecord,
	CheckResult,
	Precondition,
	ScenarioDefinition,
	ScenarioReport,
} from "./lib/types.ts";
import { errorMessage, tailText } from "./lib/util.ts";

interface CliArgs {
	outDir: string;
	only: string[];
	keep: boolean;
	list: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
	const parsed: CliArgs = {
		outDir: resolve(process.cwd(), "evals-report"),
		only: [],
		keep: process.env.EVALS_KEEP === "1",
		list: false,
		help: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			parsed.help = true;
		} else if (arg === "--list") {
			parsed.list = true;
		} else if (arg === "--keep") {
			parsed.keep = true;
		} else if (arg === "--out") {
			const value = argv[i + 1];
			if (!value) throw new Error("--out requires a directory");
			parsed.outDir = resolve(process.cwd(), value);
			i += 1;
		} else if (arg.startsWith("--out=")) {
			parsed.outDir = resolve(process.cwd(), arg.slice("--out=".length));
		} else if (arg === "--scenario") {
			const value = argv[i + 1];
			if (!value) throw new Error("--scenario requires an id or comma list");
			parsed.only.push(
				...value
					.split(",")
					.map((item) => item.trim())
					.filter(Boolean),
			);
			i += 1;
		} else if (arg.startsWith("--scenario=")) {
			parsed.only.push(
				...arg
					.slice("--scenario=".length)
					.split(",")
					.map((item) => item.trim())
					.filter(Boolean),
			);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

const HELP = `Usage: bun run scripts/evals/run.ts [options]

Options:
  --out <dir>          Directory for report.json and report.md (default ./evals-report)
  --scenario <ids>     Run only scenarios whose id matches or starts with an entry
  --list               List scenario ids and exit
  --keep               Keep the temporary run directory (default: clean up)
  --help               Show this help

Environment:
  EVALS_WORKDIR        Root for per-run scratch dirs (default: /srv/dev/devicesdk-evals
                       when /srv/dev exists, otherwise os.tmpdir())
  EVALS_BUN            Bun binary used for the server (default: bun 1.3.14 if present)
  EVALS_NODE           Node binary used for the CLI (default: node on PATH)
`;

async function discoverScenarios(): Promise<ScenarioDefinition[]> {
	const scenariosDir = fileURLToPath(new URL("./scenarios/", import.meta.url));
	const files = readdirSync(scenariosDir)
		.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
		.sort();
	const scenarios: ScenarioDefinition[] = [];
	for (const file of files) {
		const mod: unknown = await import(
			pathToFileURL(join(scenariosDir, file)).href
		);
		const candidate =
			typeof mod === "object" && mod !== null && "default" in mod
				? (mod as { default?: unknown }).default
				: undefined;
		if (
			typeof candidate !== "object" ||
			candidate === null ||
			!("id" in candidate) ||
			!("title" in candidate) ||
			!("run" in candidate) ||
			typeof (candidate as ScenarioDefinition).id !== "string" ||
			typeof (candidate as ScenarioDefinition).title !== "string" ||
			typeof (candidate as ScenarioDefinition).run !== "function"
		) {
			throw new Error(
				`Scenario ${file} must default-export a ScenarioDefinition`,
			);
		}
		scenarios.push(candidate as ScenarioDefinition);
	}
	return scenarios;
}

function workRootDefault(): string {
	if (process.env.EVALS_WORKDIR) return process.env.EVALS_WORKDIR;
	if (existsSync("/srv/dev")) return "/srv/dev/devicesdk-evals";
	return join(tmpdir(), "devicesdk-evals");
}

function ensureWorkRoot(root: string): string {
	try {
		mkdirSync(root, { recursive: true });
		return root;
	} catch {
		const fallback = join(tmpdir(), "devicesdk-evals");
		mkdirSync(fallback, { recursive: true });
		return fallback;
	}
}

/**
 * Offline dependency fixture for scaffolded projects. `devicesdk init
 * --no-install` writes a project outside the repo, so Node/esbuild/tsc must
 * still resolve @devicesdk/cli, @devicesdk/core and typescript through a
 * shared node_modules directory above every scenario workspace. The symlinks
 * point at the workspace packages built for this run; no registry is touched.
 */
function provisionOfflineNodeModules(runDir: string): void {
	const nodeModules = join(runDir, "node_modules");
	const scope = join(nodeModules, "@devicesdk");
	mkdirSync(scope, { recursive: true });
	const links: Array<[string, string]> = [
		[join(scope, "core"), join(REPO_ROOT, "packages", "core")],
		[join(scope, "cli"), join(REPO_ROOT, "packages", "cli")],
		[
			join(nodeModules, "typescript"),
			join(REPO_ROOT, "packages", "cli", "node_modules", "typescript"),
		],
		[
			join(nodeModules, "@types"),
			join(REPO_ROOT, "packages", "cli", "node_modules", "@types"),
		],
	];
	for (const [linkPath, target] of links) {
		if (!existsSync(linkPath) && existsSync(target)) {
			symlinkSync(target, linkPath, "dir");
		}
	}
}

function buildDocsIndex(bunBinary: string, runDir: string): string {
	const outPath = join(runDir, "docs-index.sqlite");
	const docsDir = join(REPO_ROOT, "apps", "docs", "src", "content", "docs");
	const script = join(
		REPO_ROOT,
		"apps",
		"server",
		"scripts",
		"build-docs-index.ts",
	);
	const result = Bun.spawnSync({
		cmd: [bunBinary, "run", script, docsDir, outPath],
		cwd: REPO_ROOT,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (result.exitCode !== 0) {
		throw new Error(
			`Failed to build docs index (${result.exitCode}): ${result.stderr.toString()}\n${result.stdout.toString()}`,
		);
	}
	if (!existsSync(outPath)) {
		throw new Error("Docs index build did not produce an output file");
	}
	return outPath;
}

function nodeVersion(nodeBinary: string): string {
	try {
		const proc = Bun.spawnSync({
			cmd: [nodeBinary, "--version"],
			stdout: "pipe",
			stderr: "pipe",
		});
		return proc.exitCode === 0 ? proc.stdout.toString().trim() : "unknown";
	} catch {
		return "unknown";
	}
}

function formatDuration(ms: number): string {
	if (ms < 1_000) return `${ms} ms`;
	return `${(ms / 1_000).toFixed(2)} s`;
}

function deriveAgentPreconditions(calls: CallRecord[]): Precondition[] {
	const items: Precondition[] = [];
	const mcpNames = new Set(
		calls.filter((call) => call.kind === "mcp").map((call) => call.name),
	);
	const cliNames = new Set(
		calls.filter((call) => call.kind === "cli").map((call) => call.name),
	);
	const viaMcp = mcpNames.has("devicesdk_create_project");
	const viaCli = cliNames.has("init");
	if (viaMcp || viaCli) {
		items.push({
			step: "project",
			reason: viaMcp
				? "Project was created by the scripted agent through MCP devicesdk_create_project; the call is counted in calls."
				: "Project was scaffolded and created by the scripted agent through CLI devicesdk init; the call is counted in calls.",
			realAgentEquivalent:
				"A real agent with an authenticated account can create a project through the same CLI or MCP tool; this is agent work, not a fixture precondition.",
			performedBy: "agent",
			countedInCalls: true,
		});
	}
	if (mcpNames.has("devicesdk_create_device")) {
		items.push({
			step: "device",
			reason:
				"Device was created by the scripted agent through MCP devicesdk_create_device; the call is counted in calls.",
			realAgentEquivalent:
				"A real agent with an authenticated account can register a device through the same MCP tool; the fixture does not create projects or devices.",
			performedBy: "agent",
			countedInCalls: true,
		});
	}
	return items;
}

const FIXTURE_SETUP_NOTE =
	"Provisioned by the harness before the scripted agent acts; not counted as agent calls. A real agent would need a human or operator for these steps, most importantly logging in and minting the admin API token (for example through the dashboard). No project or device is created by the fixture: scenarios create them through the scripted agent's CLI/MCP calls and those calls are counted. The Fixture preconditions column and fixture_preconditions total sum each scenario's recorded fixture steps (preconditions.fixture.length), so shared steps are counted once per scenario; that total is not the number of distinct human actions. The shared setup list below is deduplicated.";

function uniqueFixturePreconditions(
	scenarios: ScenarioReport[],
): Precondition[] {
	const seen = new Map<string, Precondition>();
	for (const scenario of scenarios) {
		for (const item of scenario.preconditions.fixture) {
			if (!seen.has(item.step)) seen.set(item.step, item);
		}
	}
	return [...seen.values()];
}

function renderMarkdown(report: {
	generated_at: string;
	environment: Record<string, string>;
	totals: Record<string, number>;
	fixtureSetup: {
		description: string;
		projectDeviceNote: string;
		shared: Precondition[];
	};
	scenarios: ScenarioReport[];
	dx_findings: typeof DX_FINDINGS;
}): string {
	const lines: string[] = [];
	lines.push("# DeviceSDK agent evaluation report");
	lines.push("");
	lines.push(`Generated: ${report.generated_at}`);
	lines.push("");
	lines.push("## Summary");
	lines.push("");
	lines.push(
		"| Scenario | Result | MCP calls | CLI calls | Total calls | Agent interventions | Fixture preconditions | Duration |",
	);
	lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
	for (const scenario of report.scenarios) {
		lines.push(
			`| \`${scenario.id}\` | ${scenario.success ? "PASS" : "FAIL"} | ${scenario.calls.mcp} | ${scenario.calls.cli} | ${scenario.calls.total} | ${scenario.humanInterventions.count} | ${scenario.preconditions.fixture.length} | ${formatDuration(scenario.durationMs)} |`,
		);
	}
	lines.push(
		`| **Total** | ${report.totals.passed}/${report.totals.scenarios} passed | ${report.totals.mcp_calls} | ${report.totals.cli_calls} | ${report.totals.calls} | ${report.totals.human_interventions} | ${report.totals.fixture_preconditions} | ${formatDuration(report.totals.wall_ms)} |`,
	);
	lines.push("");
	lines.push(
		"`Fixture preconditions` is the sum of per-scenario fixture steps (`preconditions.fixture.length`), not the number of distinct human actions: shared steps are counted once per scenario that records them. The deduplicated shared setup is listed under Fixture setup / preconditions below.",
	);
	lines.push("");
	lines.push("## Fixture setup / preconditions");
	lines.push("");
	lines.push(report.fixtureSetup.description);
	lines.push("");
	lines.push(report.fixtureSetup.projectDeviceNote);
	lines.push("");
	for (const item of report.fixtureSetup.shared) {
		lines.push(`- \`${item.step}\`: ${item.reason}`);
		lines.push(`  - Real-agent equivalent: ${item.realAgentEquivalent}`);
	}
	lines.push("");
	lines.push("## Scenario details");
	for (const scenario of report.scenarios) {
		lines.push("");
		lines.push(`### ${scenario.id} - ${scenario.success ? "PASS" : "FAIL"}`);
		lines.push("");
		lines.push(scenario.title);
		lines.push("");
		lines.push(scenario.description);
		if (scenario.error) {
			lines.push("");
			lines.push(`**Error:** ${scenario.error}`);
		}
		if (scenario.checks.length > 0) {
			lines.push("");
			lines.push("Checks:");
			for (const check of scenario.checks) {
				const detail = !check.ok && check.detail ? ` - ${check.detail}` : "";
				lines.push(`- [${check.ok ? "x" : " "}] ${check.name}${detail}`);
			}
		}
		lines.push("");
		lines.push("Fixture setup / preconditions:");
		if (scenario.preconditions.fixture.length === 0) {
			lines.push("- None recorded.");
		} else {
			for (const item of scenario.preconditions.fixture) {
				lines.push(
					`- fixture \`${item.step}\`: ${item.reason} Real-agent equivalent: ${item.realAgentEquivalent}`,
				);
			}
		}
		if (scenario.preconditions.agent.length > 0) {
			for (const item of scenario.preconditions.agent) {
				lines.push(
					`- agent \`${item.step}\` (counted in calls): ${item.reason} ${item.realAgentEquivalent}`,
				);
			}
		} else {
			lines.push("- agent setup: none.");
		}
		if (scenario.humanInterventions.count > 0) {
			lines.push("");
			lines.push("Human interventions:");
			for (const item of scenario.humanInterventions.items) {
				lines.push(`- \`${item.step}\`: ${item.reason}`);
			}
		} else {
			lines.push("");
			lines.push("Agent-recorded human interventions: none.");
		}
	}
	lines.push("");
	lines.push("## DX findings");
	lines.push("");
	const fixed = report.dx_findings.filter((item) => item.status === "fixed");
	const pending = report.dx_findings.filter(
		(item) => item.status === "pending",
	);
	lines.push("### Fixed");
	if (fixed.length === 0) {
		lines.push("");
		lines.push("None recorded.");
	} else {
		lines.push("");
		for (const item of fixed) {
			const files = item.files?.length
				? ` (${item.files.map((file) => `\`${file}\``).join(", ")})`
				: "";
			lines.push(
				`- \`${item.id}\` (${item.scenarioIds.join(", ")}): ${item.summary}${files}`,
			);
		}
	}
	lines.push("");
	lines.push("### Pending");
	if (pending.length === 0) {
		lines.push("");
		lines.push("None recorded.");
	} else {
		lines.push("");
		for (const item of pending) {
			const files = item.files?.length
				? ` (${item.files.map((file) => `\`${file}\``).join(", ")})`
				: "";
			lines.push(
				`- \`${item.id}\` (${item.scenarioIds.join(", ")}): ${item.summary}${files}`,
			);
		}
	}
	lines.push("");
	lines.push("## Environment");
	lines.push("");
	for (const [key, value] of Object.entries(report.environment)) {
		lines.push(`- ${key}: ${value}`);
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

async function main(): Promise<number> {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		process.stdout.write(HELP);
		return 0;
	}
	const allScenarios = await discoverScenarios();
	if (args.list) {
		for (const scenario of allScenarios) {
			process.stdout.write(`${scenario.id}\t${scenario.title}\n`);
		}
		return 0;
	}
	const scenarios =
		args.only.length === 0
			? allScenarios
			: allScenarios.filter((scenario) =>
					args.only.some(
						(filter) =>
							scenario.id === filter || scenario.id.startsWith(filter),
					),
				);
	if (scenarios.length === 0) {
		process.stderr.write("No scenarios matched.\n");
		return 2;
	}

	const bunBinary = resolveBun();
	const nodeBinary = resolveNode();
	const cliEntry = cliEntryPath();
	const coreEntry = join(REPO_ROOT, "packages", "core", "dist", "index.js");
	if (!existsSync(cliEntry)) {
		process.stderr.write(
			`CLI build not found at ${cliEntry}. Build it first:\n  pnpm --filter @devicesdk/cli... build\n`,
		);
		return 1;
	}
	if (!existsSync(coreEntry)) {
		process.stderr.write(
			`Core build not found at ${coreEntry}. Build it first:\n  pnpm --filter @devicesdk/cli... build\n`,
		);
		return 1;
	}

	const workRoot = ensureWorkRoot(workRootDefault());
	const runId = `run-${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15)}-${crypto.randomUUID().slice(0, 8)}`;
	const runDir = join(workRoot, runId);
	mkdirSync(runDir, { recursive: true });
	provisionOfflineNodeModules(runDir);
	const wallStartedAt = Date.now();
	const docsIndexPath = buildDocsIndex(bunBinary, runDir);
	const results: ScenarioReport[] = [];

	try {
		for (const scenario of scenarios) {
			const workspace = join(runDir, scenario.id);
			mkdirSync(workspace, { recursive: true });
			const startedAt = Date.now();
			let server: RunningServer | null = null;
			let ctx: ScenarioContext | null = null;
			let agent: AgentSurface | null = null;
			let success = false;
			let error: string | null = null;
			process.stdout.write(`▶ ${scenario.id} - ${scenario.title}\n`);
			try {
				server = await startServer({
					workspace,
					docsIndexPath,
					bunBinary,
				});
				const { token } = await provisionAgentToken(server.baseUrl);
				ctx = new ScenarioContext({
					scenarioId: scenario.id,
					runDir,
					workspace,
					home: join(workspace, "home"),
					tmp: join(workspace, "tmp"),
					server,
					token,
					bunBinary,
					nodeBinary,
					cliEntry,
				});
				agent = ctx.agent;
				await scenario.run(ctx);
				success = true;
				process.stdout.write(`✔ ${scenario.id} passed\n`);
			} catch (caught) {
				error = errorMessage(caught);
				process.stdout.write(`✘ ${scenario.id} failed: ${error}\n`);
				if (server && existsSync(server.logFile)) {
					try {
						const logTail = tailText(
							readFileSync(server.logFile, "utf-8"),
							2_000,
						);
						if (logTail.trim()) {
							process.stderr.write(
								`--- server.log tail (${scenario.id}) ---\n${logTail}\n--- end ---\n`,
							);
						}
					} catch {
						// Best effort diagnostics only.
					}
				}
			} finally {
				try {
					if (ctx) await ctx.cleanup();
					else if (server) await server.stop();
				} catch (cleanupError) {
					process.stderr.write(
						`Cleanup warning (${scenario.id}): ${errorMessage(cleanupError)}\n`,
					);
				}
				if (!ctx) rmSync(workspace, { recursive: true, force: true });
			}

			const calls = agent?.calls ?? [];
			const checks: CheckResult[] = [...(agent?.checks ?? [])];
			if (!success && checks.every((check) => check.ok)) {
				checks.push({
					name: "scenario completed",
					ok: false,
					detail: error ?? "unknown error",
				});
			}
			results.push({
				id: scenario.id,
				title: scenario.title,
				description: scenario.description,
				success,
				calls: {
					total: calls.length,
					mcp: calls.filter((call) => call.kind === "mcp").length,
					cli: calls.filter((call) => call.kind === "cli").length,
					details: calls,
				},
				humanInterventions: {
					count: agent?.interventions.length ?? 0,
					items: agent?.interventions ?? [],
				},
				preconditions: {
					fixture: ctx?.fixturePreconditions ?? [],
					agent: deriveAgentPreconditions(calls),
				},
				durationMs: Date.now() - startedAt,
				checks,
				error,
			});
		}
	} finally {
		if (!args.keep) {
			const rel = relative(resolve(runDir), resolve(args.outDir));
			const outInsideRun = !rel.startsWith("..") && !rel.startsWith("/");
			if (!outInsideRun) rmSync(runDir, { recursive: true, force: true });
			else {
				process.stderr.write(
					"Report output is inside the run directory; keeping the run directory so the report survives.\n",
				);
			}
		} else {
			process.stdout.write(`Kept run directory: ${runDir}\n`);
		}
	}

	const wallMs = Date.now() - wallStartedAt;
	const totals = {
		scenarios: results.length,
		passed: results.filter((item) => item.success).length,
		failed: results.filter((item) => !item.success).length,
		calls: results.reduce((sum, item) => sum + item.calls.total, 0),
		mcp_calls: results.reduce((sum, item) => sum + item.calls.mcp, 0),
		cli_calls: results.reduce((sum, item) => sum + item.calls.cli, 0),
		human_interventions: results.reduce(
			(sum, item) => sum + item.humanInterventions.count,
			0,
		),
		fixture_preconditions: results.reduce(
			(sum, item) => sum + item.preconditions.fixture.length,
			0,
		),
		wall_ms: wallMs,
		duration_ms: results.reduce((sum, item) => sum + item.durationMs, 0),
	};
	const fixtureSetup = {
		description: FIXTURE_SETUP_NOTE,
		projectDeviceNote:
			"Project and device creation is not performed by the fixture in this harness: every scenario that needs a project or device creates it through the scripted agent's CLI or MCP calls, and those calls are counted in calls. A real agent needs an authenticated account (human login or pre-provisioned token) to do the same.",
		shared: uniqueFixturePreconditions(results),
	};
	const report = {
		generated_at: new Date().toISOString(),
		environment: {
			bun: `Bun ${Bun.version}`,
			node: `Node ${nodeVersion(nodeBinary)}`,
			platform: `${process.platform}-${process.arch}`,
			server:
				"apps/server/src/server.ts (real Bun server, loopback, fresh DATA_DIR per scenario)",
			cli: "packages/cli/dist/index.js (--json)",
			workdir: process.env.EVALS_WORKDIR
				? "configured via EVALS_WORKDIR"
				: "default scratch root",
		},
		totals,
		fixtureSetup,
		scenarios: results,
		dx_findings: DX_FINDINGS,
	};
	mkdirSync(args.outDir, { recursive: true });
	writeFileSync(
		join(args.outDir, "report.json"),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	writeFileSync(join(args.outDir, "report.md"), renderMarkdown(report));
	process.stdout.write(
		`\n${totals.passed}/${totals.scenarios} scenarios passed; ${totals.mcp_calls} MCP + ${totals.cli_calls} CLI calls; ${totals.human_interventions} agent intervention(s); ${totals.fixture_preconditions} fixture precondition(s); ${formatDuration(wallMs)}\n`,
	);
	process.stdout.write(
		`Report: ${join(args.outDir, "report.json")} and report.md\n`,
	);
	return totals.failed === 0 ? 0 : 1;
}

main()
	.then((code) => process.exit(code))
	.catch((error) => {
		process.stderr.write(`Agent evals failed to run: ${errorMessage(error)}\n`);
		process.exit(1);
	});
