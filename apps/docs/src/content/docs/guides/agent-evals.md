---
title: Agent evaluations
description: Deterministic offline end-to-end scenarios for the MCP server and the CLI
sidebar:
  order: 999
---


The repository ships an offline evaluation harness under `scripts/evals/`. It
checks that a scripted agent can complete common DeviceSDK workflows using only
the public agent surface: the bundled MCP endpoint at `/mcp` and the
`devicesdk` CLI with `--json`. There is no LLM, no hardware and no external
network call.

## What a run does

For each scenario the harness:

1. starts the real server (`apps/server/src/server.ts`) on loopback with a
   fresh disposable `DATA_DIR`;
2. disables mDNS and pre-seeds firmware version markers so boot is offline;
3. registers a throwaway user and mints an admin API token (the dashboard
   precondition);
4. runs the scripted agent through MCP/CLI calls, counting calls, checking the
   expected outcomes, and optionally connecting a simulated device that speaks
   the public device WebSocket protocol;
5. writes `report.json` and `report.md`, then removes the scratch directory.

The included scenarios cover discovering how to create a project (`docs_search`,
`--help`), scaffolding with `devicesdk init --json`, simulating with the MCP
`devicesdk_simulate` tool, testing a script with `devicesdk test --json`,
deploying to a connected simulated device through MCP `dry_run` / `confirm`
with the returned `plan_token` (and checking that `confirm` without a token is
refused with `plan_token_required`), diagnosing a runtime script error through
diagnostics/logs, and recovering with
a CLI rollback plus the `passphrase_required` refusal and an encrypted backup
create/list.

## Fixture setup and preconditions

Some setup happens outside the scripted agent and is reported separately, not
counted as agent calls or agent interventions:

- the local docs index built from `apps/docs/src/content/docs`;
- the server boot, offline firmware markers, isolated environment and offline
  `node_modules` fixture;
- the throwaway account and admin API token minted over REST;
- the simulated device used by deploy, debug and recovery scenarios.

A real agent would need a human or operator for these steps, most importantly
logging in and minting an admin API token (for example through the dashboard)
or receiving a pre-provisioned token. Project and device creation is not done
by the fixture: scenarios create them through the scripted agent's CLI or MCP
calls, and those calls are counted. Reports list `fixtureSetup`,
`preconditions.fixture`, `preconditions.agent` and `fixture_preconditions`
alongside `humanInterventions`, so zero agent interventions is not presented
as zero human prerequisites.

`fixture_preconditions` (and the report's total "Fixture preconditions" cell)
is the sum of `preconditions.fixture.length` across scenarios, not the number
of distinct human actions or distinct setup items: each scenario records its
own fixture steps, so shared steps such as the server boot, docs index, admin
token and offline modules are counted once per scenario that records them. The
deduplicated shared setup is `fixtureSetup.shared`.

## Running it

```bash
pnpm install --frozen-lockfile
pnpm --filter @devicesdk/cli... build
bun run scripts/evals/run.ts
```

Reports default to `./evals-report/` (`--out <dir>` overrides). Scratch data
goes to `/srv/dev/devicesdk-evals/` on a developer machine or
`os.tmpdir()/devicesdk-evals/` elsewhere; set `EVALS_WORKDIR` to override it.
The same suite runs in the `agent-evals` CI job and uploads its report.

Each metric in the report has a precise meaning:

- **success**: every named check passed and the scenario completed;
- **calls**: MCP JSON-RPC requests plus CLI process invocations;
- **agent human interventions**: places where the scripted agent needed
  information the public surface did not provide (for example an error without
  a hint or an id only exposed in the dashboard), recorded with a reason;
- **fixture preconditions**: setup provided by the harness before the agent
  acts, counted separately with the human equivalent a real agent would need;
  the total is the sum of per-scenario fixture steps (`preconditions.fixture.length`),
  not the number of distinct human actions;
- **duration**: scenario wall-clock time.

## Adding scenarios

Scenarios live in `scripts/evals/scenarios/NN-name.ts` and default-export a
`ScenarioDefinition` with `id`, `title`, `description` and an async `run(ctx)`.
Use `ctx.agent.mcpCall(...)` or `ctx.agent.cli(...)` for actions, `expect(...)`
for checks, and `noteIntervention(...)` whenever the agent had to leave the
public surface. See `scripts/evals/README.md` for the full guide, helper flows
and fixture synchronization rules.

## Findings

The harness tracks DX defects it reveals in `scripts/evals/dx-findings.ts`.
Fixed findings each carry a small regression test; findings that would touch
protected MCP write-tool files while the plan-token branch is in flight stay
listed as pending. The generated `report.json` and `report.md` include the same
list next to the per-scenario metrics.
