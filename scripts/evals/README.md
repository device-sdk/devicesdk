# DeviceSDK agent evaluations

Deterministic, offline end-to-end scenarios that exercise the same public
surface a coding agent uses: the bundled MCP server at `POST /mcp` and the built
`devicesdk` CLI with `--json`. There is no LLM, no hardware and no external
network call. Every scenario boots a real server (`apps/server/src/server.ts`)
on loopback with a disposable `DATA_DIR`, runs a scripted agent, and cleans up.

## Why `scripts/evals/`

This is a test harness, not a publishable workspace package. Keeping it under
`scripts/evals/` keeps it out of the pnpm/Turbo build graph and npm releases,
matches the existing root `scripts/` utility area, and lets CI run it as a
lightweight job that builds the CLI first and then drives it as a subprocess.

## Prerequisites

```bash
pnpm install --frozen-lockfile
pnpm --filter @devicesdk/cli... build   # builds core, simulation and the CLI dist
```

The harness also builds the offline docs index into its own run directory from
`apps/docs/src/content/docs`, so `devicesdk_docs_search` reflects the working
tree and never needs a prebuilt `apps/server/dist/docs-index.sqlite`.

## Run

```bash
bun run scripts/evals/run.ts
# or a subset / custom report directory
bun run scripts/evals/run.ts --scenario 05 --out /tmp/evals-report
bun run scripts/evals/run.ts --list
```

`run.ts` prints progress and writes `report.json` plus `report.md` to
`./evals-report/` by default (`--out <dir>` overrides). It exits non-zero if any
scenario fails.

Scratch files (per-scenario server `DATA_DIR`, scaffolded projects, isolated
`HOME`, simulated device state) live under one run directory and are removed at
the end:

- default root: `/srv/dev/devicesdk-evals/` when `/srv/dev` exists, otherwise
  `os.tmpdir()/devicesdk-evals/`;
- override with `EVALS_WORKDIR=/path` (in CI this is set to
  `${{ runner.temp }}/devicesdk-evals`).

Use `--keep` (or `EVALS_KEEP=1`) only when debugging a failure; it leaves the
run directory in place. Reports are written outside the run directory by
default so cleanup does not delete them.

## Offline and determinism guarantees

- Server listens on `127.0.0.1:<ephemeral port>` with `ENV=local`,
  `TLS_ENABLED=false`, `DEVICESDK_ALLOW_PLAINTEXT=1`, `MDNS_ENABLED=0`.
- Firmware sync markers are pre-seeded with the versions in
  `firmware/*/package.json`, so boot never fetches GitHub.
- `SIMULATE_SANDBOX=unsafe` is a test-fixture choice (same as the server e2e
  suite) so `devicesdk_simulate` inline scripts work without bubblewrap on CI.
  Scenario scripts are trusted, fixed code; this does not change production
  defaults.
- CLI subprocesses run with an isolated `HOME`, `TMPDIR`, `npm_config_offline=true`
  and `DEVICESDK_API_URL` / `DEVICESDK_TOKEN` pointing at the scenario server.
- The simulated device fixture speaks the public device WebSocket protocol
  (capability handshake, command acks, reboot -> reconnect).

The server is started per scenario so failures cannot leak state and each
scenario is independently reproducible. Only bulk wall-clock durations vary
between runs; pass/fail, call counts and intervention counts are deterministic.

## Agent surface rule

Each scripted agent in `scenarios/*.ts` acts only through `ctx.agent`:

- `agent.mcpCall(tool, args)` / `agent.mcpRpc(method, params)` - `POST /mcp`;
- `agent.cli(args, opts)` - the built `devicesdk` CLI (normally with `--json`,
  or `--help` for discovery).

## Fixture setup and preconditions

The harness prepares these outside the scripted agent, and the report lists
them separately under `fixtureSetup` / `preconditions.fixture` (JSON) and
"Fixture setup / preconditions" (Markdown). They are not counted as agent
calls, and `0` agent interventions does not mean a real agent could start from
nothing:

- **Admin token**: the harness registers a throwaway user over REST and mints
  an admin API token before the scenario starts. A real agent needs a human to
  create an account, log in and mint a token in the dashboard, or an operator
  to pre-provision `DEVICESDK_TOKEN`. This is a human prerequisite.
- **Docs index**: the harness builds a local SQLite docs index from
  `apps/docs/src/content/docs` and passes `DOCS_INDEX_PATH` to the server. A
  deployed server already ships with its index built.
- **Server and offline environment**: the harness boots the server on loopback
  with a fresh `DATA_DIR`, disables mDNS, pre-seeds firmware version markers,
  isolates `HOME`/`TMPDIR`, and symlinks workspace packages and TypeScript into
  a shared `node_modules` so scaffolded projects resolve modules without
  registry access.
- **Simulated device**: scenarios that need a connected device use a fixture
  that speaks the public device WebSocket protocol, plus REST waits on status
  and logs to synchronize deterministic steps. A real agent needs physical or
  virtual hardware already connected.

Project and device creation is **not** a fixture precondition in this harness.
Scenarios that need a project or device create them through the scripted
agent's CLI or MCP calls (`devicesdk init`, `devicesdk_create_project`,
`devicesdk_create_device`); those calls are counted in `calls` and listed as
`preconditions.agent` with `performedBy: "agent"`. No REST endpoint is used to
create projects or devices. The REST fixture is only used for account/token
preconditions and for waiting on device status/logs.

The `fixture_preconditions` total (the `Fixture preconditions` column and
total in `report.md`) is the **sum of `preconditions.fixture.length` across
scenarios**, not the number of distinct human actions or distinct setup items.
Every scenario records its own fixture steps, so shared steps (server, docs
index, admin token, offline `node_modules`, and the simulated device when
used) are counted once per scenario that records them. The deduplicated list
of shared setup is `fixtureSetup.shared` (and the "Fixture setup /
preconditions" section of the Markdown report).

## Metrics

Each scenario report includes:

- **success** - every `expect` check passed and the scenario completed;
- **calls** - total MCP + CLI calls, with a breakdown and per-call records
  (each MCP JSON-RPC request, including `tools/list`, and each CLI process
  invocation counts once);
- **agent human interventions** - points where the scripted agent needed
  information that was not available through the public surface (for example an
  id only shown in the dashboard, or an error with no actionable hint). Record
  them explicitly with `agent.noteIntervention(step, reason)` and explain why;
  `0` means the scripted agent's MCP/CLI actions needed no human help, not that
  the run had no human prerequisites;
- **fixture preconditions** - setup provisioned by the harness before the agent
  acts, listed with the real-agent human equivalent; counted separately from
  agent interventions in the totals (`fixture_preconditions`, which sums the
  per-scenario `preconditions.fixture.length` values rather than counting
  distinct human actions);
- **preconditions.agent** - project/device setup performed by the scripted
  agent through CLI/MCP and counted in calls (`countedInCalls: true`);
- **duration** - wall-clock milliseconds for that scenario;
- **checks** - named assertions with failure detail.

`dx-findings.ts` records the DX defects found by the scenarios as `fixed` or
`pending`; `run.ts` includes them in both reports.

## Adding a scenario

1. Create `scripts/evals/scenarios/NN-short-name.ts` (files are auto-discovered
   in sorted order) and default-export a `ScenarioDefinition`:

   ```ts
   import type { ScenarioDefinition } from "../lib/types.ts";

   const scenario: ScenarioDefinition = {
     id: "08-my-flow",
     title: "Short title",
     description: "What a real agent tries to do.",
     async run(ctx) {
       const result = await ctx.agent.mcpCall("devicesdk_whoami", {});
       ctx.agent.expect("whoami succeeds", result.ok, JSON.stringify(result));
     },
   };

   export default scenario;
   ```

2. Use `createProjectAndDevice`, `mcpPlanAndConfirm` from
   `lib/flows.ts` for the common MCP setup. `mcpPlanAndConfirm` requires the
   `plan_token` string from the `dry_run`/plan response and passes it on
   `confirm`; scenario 05 also checks that a `confirm` without a token is
   refused with `plan_token_required`.
3. For device flows call `ctx.startDevice(projectId, deviceId)` (after a first
   script version exists) and use `ctx.waitForDeviceStatus` /
   `ctx.waitForDeviceLog` before asserting; these wait on the fixture, not the
   agent.
4. Prefer `expect` over ad-hoc throws: every check appears in the report.
   Keep the agent honest: if it had to leave the MCP/CLI surface to learn
   something, call `ctx.agent.noteIntervention(...)` with the reason.
5. Run `bun run scripts/evals/run.ts --scenario 08`, then the whole suite a
   few times to confirm counts and pass/fail are stable. Run
   `pnpm exec biome check scripts/evals`.
6. If the scenario exposes a DX bug, fix it with a focused test (or record it
   in `dx-findings.ts` as `pending` when it needs a protected MCP file or a
   larger change).

## CI

`.github/workflows/ci.yml` has an `agent-evals` job that runs this suite on
`ubuntu-latest` after building the CLI, uploads `evals-report/` as an artifact,
and writes the markdown summary to the job summary. It runs offline in
loopback and has a 10-minute timeout; typical runtime is a few seconds plus
install/build.
