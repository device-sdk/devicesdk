# DeviceSDK - Agent Guide

This file provides guidance to AI coding agents (OpenCode, Claude Code, Cursor,
etc.) when working with code in this repository.

## What this is

DeviceSDK is a **self-hosted, open-source (AGPL-3.0)** IoT platform: users write
TypeScript device scripts, deploy them via CLI to a server they run themselves
(Raspberry Pi, NUC, Docker), and microcontrollers (ESP32/Pico) connect to that
server over WebSocket. Distributed as a Docker image containing the Bun server +
dashboard UI. There is no cloud/SaaS component - the Cloudflare-hosted era ended
with the self-host refactor (see ROADMAP.md for direction; the old Workers
implementation is preserved in pre-refactor git history).

## Build & Development Commands

```bash
# Build everything (Turbo handles dependency order: core → cli/server/simulation → dashboard/website).
# Examples are excluded from the root build because they depend on the CLI binary;
# build them individually from inside each example directory when needed.
pnpm build

# Dev servers
pnpm dev --filter @devicesdk/server      # Bun server on port 8080 (bun run --watch)
pnpm dev --filter @devicesdk/dashboard   # Quasar dev server on port 9000
pnpm dev --filter @devicesdk/simulation  # Vite dev on port 9002
pnpm dev --filter @devicesdk/website     # Vite + vite-ssg dev server
pnpm local                               # server + dashboard concurrently

# Server checks
pnpm check-types --filter @devicesdk/server   # tsc
pnpm lint --filter @devicesdk/server          # Biome

# Website checks
pnpm lint --filter @devicesdk/website         # tsc --noEmit
pnpm check-types --filter @devicesdk/website  # tsc --noEmit
cd apps/server && bun run scripts/generate-openapi.ts   # regen openapi.json

# Tests
pnpm test                                     # all unit tests via Turbo (no Playwright/browsers)
pnpm --filter @devicesdk/server test          # server unit tests (bun test)
pnpm --filter @devicesdk/cli test             # CLI unit tests (vitest)
pnpm --filter @devicesdk/dashboard test:unit  # Vitest component tests (runs on push and PR in CI)
pnpm --filter @devicesdk/dashboard test:e2e   # Playwright E2E (push and PR in CI, requires browsers)

# Docker
docker build -t devicesdk .
docker compose up -d                          # serves everything on :8080
```

The server stores ALL state under `DATA_DIR` (default `./data`, `/data` in
Docker): `devicesdk.sqlite` (WAL),
`scripts/{userId}/{projectSlug}/{deviceSlug}/{versionId}.js`, `firmwares/`.

## Monorepo Architecture

pnpm + Turborepo. Bun is the **server runtime only** - the CLI runs on plain
Node for npm users.

**`apps/server`** (`@devicesdk/server`) - THE backend. Bun + Hono + Chanfana
(OpenAPI) + Zod + bun:sqlite. One process, one port (8080): REST API under
`/v1/*`, device + watcher WebSockets, dashboard SPA static serving, OpenAPI docs
at `/api-docs`, and a bundled MCP server at `/mcp` (OAuth 2.1 or static API
tokens) for AI coding agents.

**`apps/dashboard`** - Vue 3 + Quasar SPA. Local email/password auth
(register/login). Built `dist/spa` is served same-origin by the server;
`VITE_API_HOST` only matters for `quasar dev`. The look follows Vercel's: tokens
and shared classes in `src/css/app.scss`, icons in `src/lib/icons.ts` (see the
`write-vue-components` skill).

**`packages/core`** - published types + `DeviceEntrypoint` base class (user
script surface), the headless harness (`@devicesdk/core/harness`) and the shared
device engine (`@devicesdk/core/engine`). No runtime deps.

**`packages/transport-mqtt`** - private; the MQTT broker (aedes) that the server
loads when `MQTT_ENABLED` is on.

**`packages/cli`** - `devicesdk` binary: login/build/deploy/flash/logs/status/dev.
Host resolution precedence: `DEVICESDK_API_URL` env → `--host` flag → host stored
in `~/.devicesdk/credentials.json` → mDNS auto-discovery (`devicesdk.local`).
`devicesdk login` without `--host` works on most LANs via mDNS; pass `--host` for
non-default setups or when mDNS is unavailable. `devicesdk test`, MCP
`devicesdk_simulate` and `devicesdk dev` all run on `@devicesdk/core/engine`.
`dev` runs the engine in a worker thread and serves the simulation UI over a
local HTTP/WebSocket server; a blocked worker is killed and restarted.

**`apps/simulation`** - Vue UI for the CLI dev simulator (built dist embedded in
CLI).

**`apps/website`** - Vue 3 + Vite SSG marketing site. The documentation now lives
in **`apps/docs`** (Nimbus/Astro, served from `https://docs.devicesdk.com`).
Website build consumes `apps/server/openapi.json` for the `/api/` reference.

**`integrations/home-assistant`** - Home Assistant custom integration (Python
3.14, outside pnpm/Turbo; its own workflow runs ruff, pytest and hassfest). It
uses only the public REST API and the watch WebSocket.

**`firmware/esp32`, `firmware/pico`** - C/C++ WS clients; `firmware/common` has the C
code that both build (setup page, update rules, SHA-256). Both update over the
network with two slots; the Pico has its own bootloader
(`firmware/pico/IMPLEMENTATIONS.md`, tests in `test/{unit,emulator,host}`). Both always use TLS
with the server's CA pinned in the image; plain `ws://` exists only in
development builds (`CONFIG_DEVICESDK_ALLOW_PLAINTEXT` / `PICO_ALLOW_PLAINTEXT`)
and only for hosts with an explicit port. `firmware/esp32/IMPLEMENTATIONS.md`
maps the ESP32 source files. Binaries are published to versioned GitHub
Releases (`firmware-esp32@vX.Y.Z`, `firmware-pico@vX.Y.Z` tags) only when the
changeset "Version packages" PR bumps a firmware version: the workflow gates
publishing on whether that version's release tag already exists (a failed
publish self-heals on the next firmware push) and fills the release notes from
the changeset changelog section in `firmware/*/CHANGELOG.md` via
`firmware/scripts/release-notes.sh`. `@devicesdk/server` depends on both
firmware packages (`workspace:*`), so changesets bump the server in lockstep
with every firmware release; the server fetches exactly the pinned firmware
release from GitHub Releases at boot (`foundation/firmwareSync.ts`) instead of
bundling firmware into the image, so a freshly built image always serves the
firmware it was released with. docker.yml waits for the pinned firmware
releases to exist (failing on timeout) before publishing an image, so a pulled
image never 404s on first boot.

### Server architecture (apps/server)

- **Boot**: `src/server.ts` - loadConfig → open SQLite (WAL) → `applyMigrations`
  → construct services → start firmware sync → `Bun.serve` → janitor interval.
  Services object is passed as `c.env` to Hono and **keeps the old Cloudflare
  binding names** (`SCRIPTS`, `FIRMWARES`, `DEVICE`, `DB`) so ported endpoint
  code reads naturally.
- **DB layer**: `src/db/bunSqliteQB.ts` (workers-qb QueryBuilder over
  bun:sqlite, D1-shaped results) for `c.get("qb")`; `src/db/d1Compat.ts`
  (prepare/bind/first/all/run/batch facade) for `c.env.DB` call sites;
  `src/db/migrate.ts` runs `migrations/*.sql` sequentially. **Never run
  migration SQL through workers-qb Query objects** - `trimQuery()` collapses
  newlines so `--` comments swallow SQL (see TROUBLESHOOT.md).
- **Auth**: `src/foundation/auth.ts` - Bearer token → session cookie → `dsdk_`
  CLI token → API token hash. Local accounts via `Bun.password` (argon2id) in
  `src/endpoints/auth/localAuth.ts`; CLI device-code flow in
  `src/endpoints/cli-auth/`. First registered user is always allowed;
  `ALLOW_REGISTRATION=false` closes signups after that.
- **Device runtime**: user-script semantics live in
  `@devicesdk/core/engine` (published): FIFO dispatch, console capture, cron schedule
  (missed slots skipped), inter-device RPC depth, command ids/validation/
  capability gate/timeouts and KV rules. `src/runtime/` is the server adapters:
  - `deviceHub.ts` - session registry keyed `${projectId}:${deviceId}` (UUIDs);
    sessions live for the process lifetime and serve watchers/RPC even while the
    device is offline.
  - `deviceSession.ts` - WS lifecycle and handshake, single live socket and
    destroy; it wires the parts below, which share `deviceContext.ts`.
  - `deviceFeed.ts` (logs, entity states, watchers/backfill), `deviceErrors.ts`,
    `deviceFirmware.ts` (capabilities and command gate), `deviceCommands.ts`
    (REST/MCP commands, sent by `directCommands.ts`),
    `cronTimer.ts`, `deviceOta.ts`, `usageMeter.ts`.
  - `scriptWorker.ts` - entry of the worker thread that runs the `DeviceEngine`
    of one device; `scriptRunner.ts` is its server side, with the watchdog that
    stops a blocked script; `workerProtocol.ts` has the messages. The main thread
    never runs user code. In Docker the worker is its own bundle
    (`SCRIPT_WORKER_BUNDLE`).
  - `engineHost.ts` - starts the script, runs its connect/disconnect and restarts
    it with backoff after a crash. REST/MCP commands go through
    `directCommands.ts`, never through the script.
    Engine-ready waits are bounded at 5 s: a script that never finishes
    `onDeviceConnect` cannot hang commands or later handshakes; its lifecycle
    hooks stay queued in the engine FIFO and its crons stay unarmed until a
    new deploy/reconnect completes connect. A connect already in flight
    collapses queued handshakes instead of stacking them.
  - `engineAdapters.ts` - SQLite `EngineStorage` over `device_kv`, used by the
    worker through messages.
  - `consoleCapture.ts` - adapter for the engine's single AsyncLocalStorage
    console patch; `logger.ts` binds the raw console at module load so server
    logs are never captured.
  - `devicesBridge.ts` - inter-device RPC lookup (same-project trust model).
  - `transports.ts` / `transportHost.ts` - other ways for a board to connect
    (`TransportPlugin` in `packages/core/src/transport.ts`): the MQTT broker of
    `packages/transport-mqtt`, imported only with `MQTT_ENABLED`, and files in
    `DATA_DIR/plugins`. A transport logs the device in and hands its messages to
    the same `DeviceSession`. The firmware download writes the transport into
    the image; changing it needs a USB flash.
  - WS routes: `src/endpoints/devices/wsRoutes.ts` via the shared `src/ws.ts`
    `createBunWebSocket` singleton - the same instance must feed both route
    handlers and `Bun.serve({ websocket })`, and the services object must carry
    the Bun `server` handle for upgrades.
- **Watch protocol** (unchanged from the cloud era, dashboard + CLI depend on
  it): frames `{event: "log"|"status"|"state"|"history_complete", data,
  replay?}`; `?backfillLimit=N&backfillLevel=warn` replays history oldest-first
  then `history_complete`. `status` frames also carry `lastError`
  (`{message, kind, at}` or null; F3.6) so a subscriber sees the last script
  error without reading logs. On attach the server replays each entity's
  last-known value as a `state` frame with `replay: true` (before
  `history_complete`); `?backfillLimit` still controls log replay only.
- **Metrics**: `src/foundation/usageMetrics.ts` - 5-minute SQLite buckets in
  `device_usage`; windows 1h/12h/7d. No cost estimation (that was a
  cloud-billing concept).
- **Entity state**: `src/runtime/stateStore.ts` - `DEVICE.emitState` persists a
  last-known value per (device, entity) plus bounded history
  (`device_entity_states`, 7 days / 10k rows per device, 1 s coalescing,
  5 min dedupe heartbeat, 50 writes/s budget); served by `GET .../state` and
  `GET .../state/:entity` (since/until/limit/cursor/downsample).
- **MCP**: `src/mcp/` - stateless Streamable HTTP MCP server at `POST /mcp`
  (`@modelcontextprotocol/server` 2.x `createMcpHandler`, fresh `McpServer` per
  request, no `Mcp-Session-Id`, no server-to-client push). Dual-era by default
  (`MCP_LEGACY_CLIENTS=stateless`, plans/024): modern 2026-07-28
  (`server/discover`, per-request `_meta` envelope, `MCP-Protocol-Version`,
  `Mcp-Method`/`Mcp-Name`, `resultType`, `responseMode: 'json'`) and 2025-era
  legacy clients from the same factory; legacy POSTs keep returning single
  JSON bodies (the route converts the v2 legacy SSE result), and
  `MCP_LEGACY_CLIENTS=reject` makes the endpoint modern-only (`-32022` for
  legacy `initialize`). Host/Origin are validated in `route.ts` against a
  startup allowlist snapshot `config.mcpAllowedHosts` (loopback,
  `<MDNS_HOSTNAME>.local`, OS hostname, local interface IPs, `PUBLIC_URL` host,
  plus `MCP_ALLOWED_HOSTS`; literal IP Hosts always accepted; effective hosts
  logged at startup). Bearer-authenticated requests (API/OAuth/CLI token) may
  use an unlisted Host and log one hostname-only `warn` per hostname; cookie/
  session auth (which `mcpAuth` accepts) stays strict 403. A present `Origin`
  must be allowlisted or match Host (all eras), else 403. `/mcp` bodies are
  capped at 16 MiB (early 413 for larger Content-Length; streamed bodies cut at
  the cap); legacy SSE-to-JSON response buffering is capped at 8 MiB. Every
  `devicesdk_*` tool re-enters the REST API in-process
  (`app.request(path, init, c.env)`, forwarding the caller's own
  Authorization/Cookie header) instead of duplicating query logic - one source
  of truth for validation and response shapes; scope checks, rate limits (429
  envelope before the handler), schemas, annotations and Bearer/OAuth auth are
  unchanged. **MCP parity is a rule**: whatever the dashboard or REST API can do
  must have a tool. A new authenticated route needs a tool, or an entry with its
  reason in `ROUTES_WITHOUT_TOOL` (`src/mcp/catalog.ts`);
  `tests/unit/mcp-route-coverage.test.ts` checks it. New body or query fields
  must reach the tool too. `devicesdk_docs_search` queries a SQLite FTS5 index built at
  server build time from `apps/docs/src/content/docs/**/*.md`
  (`scripts/build-docs-index.ts`), not a network call. GET/DELETE /mcp are 405
  (stateless - nothing to resume or terminate).
- **Gallery**: `examples/gallery` is the only source of the ready-made
  automations: `gallery.json` (parts, pins, entities, alerts, panel cards), one
  script and one scenario test each. `src/gallery/` bundles it with a Bun macro
  and gives each board its pins (`boardPins.ts`); `/v1/examples`, the dashboard's
  Gallery and script templates, and the MCP tools read that. After a change run
  `bun run gallery-docs` in `apps/server`, which writes
  `apps/docs/src/content/docs/automations/` (never edit those pages by hand).
- **OAuth**: `src/oauth/` - a minimal OAuth 2.1 authorization server
  additive to static API tokens: PKCE-required authorization-code grant, open
  (rate-limited) dynamic client registration (RFC 7591), no refresh tokens.
  Access tokens are `tokens` rows with `managed=1` and a real `expires_at`
  (30 days) - revocable from the dashboard's Tokens page like any other
  token. `foundation/auth.ts`'s `mcpAuth` wrapper adds a `WWW-Authenticate`
  header on 401s so MCP clients discover
  `/.well-known/oauth-protected-resource` automatically.
- **Sharing**: `project_members` gives another account the role `view` or `edit`
  in a project. Every handler finds its project with `resolveProject` /
  `resolveProjectAndDevice` (`foundation/projectDeviceResolve.ts`), which also
  checks the role against the scope of the route: `view` has the `read` routes,
  `edit` also `write` and `hardware`, only the owner has `admin`. Never query
  `projects` by `user_id` in an endpoint. Script files and device tokens belong
  to the owner (`project.user_id`), not to the caller. The dashboard hides
  controls with `useProjectRole()`.
- **Actions/webhooks**: `foundation/deviceActions.ts` runs a public script
  method for an HTTP caller (`POST .../call/:method`, scope `write`) through
  the same `handleRemoteCall` path as inter-device RPC. `endpoints/webhooks/`
  adds per-device signed URLs (`POST /v1/hooks/:id`, no token); the signature
  scheme lives in `foundation/webhookSignature.ts` and is shared with alerts.
- **Alerts**: `src/alerts/` - opt-in webhook/ntfy notifications (`ALERT_*` env)
  for offline/online/script-error events. `AlertService` is the `AlertSink` the
  device sessions report to; an outage lives in `devices.offline_since` /
  `offline_alerted_at` so it alerts once even across restarts. A device that
  loses power is only noticed by the WebSocket `idleTimeout` in `src/ws.ts`.
  Alerts by value (`valueRules.ts`) have two origins: added by hand (dashboard,
  API, MCP), or `alerts` in `devicesdk.ts`, stored in `device_scripts.alerts` and
  applied by a deploy or a rollback to that version (`applyVersion`).
- **Janitor**: `src/janitor.ts` hourly - expired sessions/CLI codes, OAuth
  codes, expired API tokens, old logs/usage.
- **mDNS**: `src/foundation/mdns/` - a zero-dependency multicast-DNS responder
  (`node:dgram`) advertising the server as `<MDNS_HOSTNAME>.local` (default
  `devicesdk`) so LAN devices resolve it without a static IP. `dnsPacket.ts` is
  the pure wire codec; `responder.ts` wraps it in a socket. Started in
  `server.ts` after the janitor (toggle `MDNS_ENABLED`), stopped on
  SIGINT/SIGTERM with a TTL-0 goodbye.
- **Response format**: `{ "success": true, "result": ... }` or
  `{ "success": false, "error": "..." }`.

### Device script contract (user-facing, do not break)

A script is a class with optional
`onDeviceConnect/onDeviceDisconnect/onMessage/onCron` and a `crons` map; env
exposes `DEVICE` (command sender + `kv`), `DEVICES` (same-project RPC), `VARS`
(env vars). Public methods on the class are callable cross-device; lifecycle
methods are blocked from RPC. Each script runs in its own Bun worker thread
with full privileges (user-owned code on the user's own server - that's the trust
model): the thread protects the server from bugs, not from malicious code.

## Source-of-Truth Locations

| Concern | Canonical Location |
|---------|-------------------|
| Shared types and device abstractions | `packages/core` |
| Auth middleware + sessions | `apps/server/src/foundation/auth.ts` |
| Local account endpoints | `apps/server/src/endpoints/auth/localAuth.ts` |
| Server config/env vars | `apps/server/src/config.ts` |
| DB adapters + migration runner | `apps/server/src/db/` |
| Database schema | `apps/server/migrations/` (sequential SQL files) |
| Table type definitions | `apps/server/src/types.d.ts` |
| Device runtime (sessions/crons/RPC/logs) | `packages/core/src/engine` + `apps/server/src/runtime/` |
| Script validation (static, Bun.Transpiler) | `apps/server/src/foundation/scriptValidator.ts` |
| Blob storage (scripts/firmwares) | `apps/server/src/storage/fsBlobStore.ts` |
| mDNS responder (`<name>.local`) | `apps/server/src/foundation/mdns/` |
| Usage metrics | `apps/server/src/foundation/usageMetrics.ts` |
| Watch WebSocket routes | `apps/server/src/endpoints/devices/wsRoutes.ts` |
| Dashboard watch composable | `apps/dashboard/src/composables/useDeviceStream.ts` |
| Bundled MCP server (`/mcp`) | `apps/server/src/mcp/` |
| OAuth 2.1 authorization server | `apps/server/src/oauth/` |
| Docs source content | `apps/docs/src/content/docs/` |
| Docs FTS5 index builder | `apps/server/scripts/build-docs-index.ts` |
| HA entity types/persistence | `packages/core` + `apps/server/src/endpoints/devices/{get,upsert}DeviceEntities.ts` |
| ESP32/Pico image checksum patching | `apps/server/src/foundation/{esp32ImageChecksum,picoUf2Checksum}.ts` |
| Endpoint patterns | `apps/server/src/endpoints/` (Hono + Chanfana + Zod) |
| License | `LICENSE` (AGPL-3.0-only) |

## Open-source discipline

- The repo is public and **tests are open-source** - add tests alongside the
  code they cover. Server tests run via `bun test`
  (`pnpm test --filter @devicesdk/server`), the CLI via vitest, the dashboard
  via vitest/Playwright.
- No telemetry/phone-home in the server. Optional integrations must be opt-in
  env config.
- Never commit secrets; `client_secret*.json` and `.dev.vars` are gitignored.

## Anti-Redundancy Rules

- **Search before creating**: check `packages/core`,
  `apps/server/src/foundation/`, and existing endpoint patterns before writing
  new helpers.
- **Import from canonical sources**: types from `@devicesdk/core`, auth from
  `foundation/auth.ts`, queries via `c.get("qb")` / `c.env.DB`.
- **One source of truth**: no "V2" copies.

## Multi-Agent Safety

- Do **not** create/apply/drop `git stash` entries unless explicitly requested.
  Assume other agents may be working; keep unrelated WIP untouched.
- When the user says "push", you may `git pull --rebase` to integrate latest
  changes (never discard other agents' work). When the user says "commit", scope
  to your changes only.
- Create your **own** worktree per change (named after the change - see Git
  Workflow). Never create, remove, or modify a worktree or branch you didn't
  create.
- Do **not** switch branches unless explicitly requested.
- When you see unrecognized files, keep going; focus on your changes and commit
  only those.

## Git Workflow

- **Never commit directly to `main`, and never work in the main checkout.** Start
  every task by creating a dedicated worktree and branch named after the feature
  or change you are asked to do:

  ```bash
  git worktree add .worktrees/<feature-name> -b <feature-name>
  ```

  Work only inside that worktree. Do not create, remove, or modify worktrees or
  branches you did not create.

- **Before every commit**, run `pnpm lint`. Do not commit if linting fails.
- **Every PR must include a changeset** referencing every workspace package
  touched (npm-published: `@devicesdk/core`, `@devicesdk/cli`;
  private-with-changelog: `@devicesdk/server`, `@devicesdk/dashboard`,
  `@devicesdk/simulation`, `@devicesdk/website`). Create it early in the branch
  with `pnpm changeset` so CI can validate it.
- **Example projects are ignored by changesets** (`@devicesdk/example-*`) - they
  are not versioned and need no changeset entry.
- **Firmware changes MUST include a changeset**
  (`@devicesdk/firmware-esp32` / `@devicesdk/firmware-pico`) - the version bump
  triggers the firmware build + versioned-release publish (`firmware-*.yml`). No
  changeset = won't ship.
- **Never set a `major` bump without explicit user consent.**
- **Finish the change by opening a PR into `main`** (`gh pr create --base main`)
  when the `origin` remote points to `github.com/device-sdk/devicesdk`.
  If the remote URL is a fork or any other repository, do not open a PR
  automatically. Instead, tell the user the task is finished and ask how they
  would like to proceed (e.g. push to their fork, open a PR against upstream, or
  stop here).

## Changesets

The monorepo uses `@changesets/cli` for versioning and release management.

- **Public packages** (`private: false`) are published to npm by `pnpm release`:
  `@devicesdk/core`, `@devicesdk/cli`.
- **Private packages** (`private: true`) are version-bumped and get changelog
  entries, but are **not** published to npm. This includes the runtime apps:
  `@devicesdk/server`, `@devicesdk/dashboard`, `@devicesdk/simulation`, and
  `@devicesdk/website`.
- The `@devicesdk/website` package follows the same changeset lifecycle as the
  CLI: create a changeset with `pnpm changeset`, the "Version packages" PR bumps
  `apps/website/package.json` and `apps/website/CHANGELOG.md`, and the current
  version is the source of truth for the site release. The actual Cloudflare
  Pages deploy is handled by `.github/workflows/website-deploy.yml`.
- Always create a changeset for any user-visible change in a published or
  private-with-changelog package. Docs-only fixes under `apps/docs/src/content/docs/`
  that do not touch `apps/website` code can be covered by a `@devicesdk/docs`
  changeset because the docs app consumes them.

## CI Runner Image

All CI runs on GitHub-hosted `ubuntu-latest` (free for public repos).
`firmware-esp32.yml` runs its ESP-IDF build jobs (`build-quick` and `build`) in
the official `espressif/idf:v5.5.1` container, pinned by digest, which already
ships ESP-IDF 5.5.1 and the esp32/esp32c3/esp32c61/esp32s3 toolchains. If a workflow
needs a missing system package, **ask the user to add it to the base image** or
install it explicitly; GitHub-hosted runners have passwordless sudo, so
workflows may `apt-get install` what they need (see the pico toolchain step in
`firmware-pico.yml`). The old out-of-band Proxmox self-hosted runner image
(`mediabox-*`) no longer exists.

### Firmware ESP32 CI cost policy

The old workflow paid for a full ESP-IDF build of all targets on every pull
request and push, which is expensive on hosted minutes (and the self-hosted
pool is gone). To cut GitHub-hosted minutes:

- Triggers are path-filtered to `.github/workflows/firmware-esp32.yml`,
  `firmware/esp32/**` and `firmware/scripts/**`.
- `pull_request`: `build-seq-gate`, `unit-tests`, `python-tests` plus one
  representative target (`build-quick`: `esp32c61-8mb`, the 8 MB OTA layout)
  instead of all targets. The other targets are covered by release
  builds and manual full builds.
- Push to `main` without a pending release: only the gate and host/Python tests
  (no ESP-IDF target build); the PR already compiled the representative target.
- Push to `main` with `needs-release.publish == 'true'` (changeset release
  version bump), or `workflow_dispatch`: the full `build` job of all targets;
  `validate-artifacts` and a separate host `attest` job (no container, main
  ref only, downloads the uploaded artifact, checks SHA256SUMS and attests the
  signable binaries) run after it. `workflow_dispatch` is the manual
  full-build escape hatch; with `publish=false` it builds/validates/attests all
  targets without creating a release.
- `publish-release` needs `build`, `validate-artifacts`, `attest` and
  `needs-release`, verifies the downloaded artifact's SHA256SUMS, and keeps the
  main-ref, non-PR, explicit dispatch-input and `needs-release.publish ==
  'true'` guards. Never add `environment: release` until the owner creates that
  protected environment.
- ESP-IDF and toolchains come from the pinned container image (no per-run
  clone/install); ccache (`.ccache`, 500 MB cap), managed components, gtest
  deps and pip wheels are cached. Every job has `timeout-minutes`.

Run the full build without publishing:

```bash
gh workflow run firmware-esp32.yml --ref main -f publish=false
```

Add `-f publish=true` only when intentionally publishing from `main`.

## Coding Standards

- **Strict types**: no `any` in implementation code; use `unknown` + narrowing.
- **Validate at boundaries**: all external input (request bodies, CLI args, env
  vars, WebSocket messages) via Zod or explicit checks.
- **File size**: keep files under ~700 LOC.
- **IDs**: `crypto.randomUUID()`; timestamps `Date.now()` (epoch ms).
- Bun-specific APIs (`bun:sqlite`, `Bun.password`, `Bun.serve`,
  `Bun.Transpiler`) belong in `apps/server` only - never in `packages/*` (those
  run on Node).
- **No em-dashes**: Never write em-dashes (`—`). Use a hyphen (` - `), a colon, a semicolon, or restructure the sentence.

## Agent Configuration

This repository is configured for OpenCode and Claude Code:

- `opencode.json` - project configuration (loaded into every session).
- `.opencode/skills/` - reusable skill prompts for common tasks (PR workflow,
  API endpoints, firmware, Vue components, SQL queries, local E2E, website URL
  changes).
- `.opencode/commands/` - slash commands (`/review-pr`, `/prepare-pr`,
  `/merge-pr`, `/run-local-e2e`, `/pull`, `/feature`) that trigger the
  corresponding skills.
- `CLAUDE.md` - symlink to this file so Claude Code loads the same guidance
  automatically.

When working on the project, make sure these files stay up to date and that any
agent-specific guidance remains consistent with `AGENTS.md`.

## Troubleshooting Log

Maintain `TROUBLESHOOT.md` at the repo root. **Consult it first** when stuck;
record mistakes, non-obvious solutions, and Q&A using the established entry
format. Don't duplicate entries.

## Knowledge Capture

After completing any significant task, evaluate whether the work produced
knowledge worth persisting (AGENTS.md, TROUBLESHOOT.md, `.opencode/skills/`,
auto-memory). Treat it as the final step before reporting completion.
