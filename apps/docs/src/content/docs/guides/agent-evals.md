---
title: Agent evaluations
description: Run the offline scenarios in scripts/evals that check whether an agent can use the DeviceSDK MCP server and CLI, and add your own
sidebar:
  order: 999
---

This page is for people who change DeviceSDK itself. The repository has a test
suite, `scripts/evals/`, that checks if an agent can do common tasks with only
the [MCP server](/mcp/) and the `devicesdk` CLI with `--json`. The "agent" is a
script: there is no language model, no hardware and no internet access.

## Run the scenarios

You need Bun, Node.js and pnpm. From the root of the repository:

```bash
pnpm install --frozen-lockfile
pnpm --filter @devicesdk/cli... build
bun run scripts/evals/run.ts
```

The result is in `./evals-report/` (`report.json` and `report.md`). The command
fails if a scenario fails.

| Option | What it does |
| --- | --- |
| `--list` | Show the scenarios |
| `--scenario 05` | Run only some scenarios |
| `--out <dir>` | Write the report to another directory |
| `--keep` | Keep the temporary files, to examine a failure |

`EVALS_WORKDIR` sets the directory for temporary files.

## What each scenario checks

| Scenario | The agent must |
| --- | --- |
| `01-discover-install` | Find out how to create a project, with the docs search and `--help` |
| `02-create-project` | Create a project with `devicesdk init --json` |
| `03-simulate` | Run a script with `devicesdk_simulate` |
| `04-test-script` | Test a script with `devicesdk test --json` |
| `05-deploy-mcp` | Deploy with a plan and its `plan_token`, and be refused without the token |
| `06-debug-runtime-error` | Find a script error with diagnostics and logs |
| `07-recover-rollback` | Roll back with the CLI and create an encrypted backup |

For each scenario, the suite starts a real server with an empty data directory,
creates an account and an `admin` API token, and runs the agent. Scenarios that
need a device use a simulated one that speaks the real WebSocket protocol.

## Read the report

| Field | Meaning |
| --- | --- |
| success | All checks passed |
| calls | MCP requests plus CLI commands |
| agent human interventions | Times the agent needed something that MCP and the CLI did not give, each with a reason |
| fixture preconditions | Setup steps the suite did for the agent, such as creating the token. A step used by three scenarios counts three times. |
| duration | Time of the scenario |

A real agent needs a person for the setup steps, so zero interventions does not
mean that no person is needed.

## Add a scenario

Create `scripts/evals/scenarios/NN-name.ts` with a default export that has `id`,
`title`, `description` and `run(ctx)`:

- `ctx.agent.mcpCall(...)` and `ctx.agent.cli(...)` do an action.
- `ctx.agent.expect(...)` checks a result.
- `ctx.agent.noteIntervention(...)` records something the agent could not do alone.

The helpers and rules are in `scripts/evals/README.md`.
