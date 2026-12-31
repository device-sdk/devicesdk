# @devicesdk/dashboard

## 0.7.0

### Minor Changes

- 4334ecc: Alerts by value can be in `devicesdk.ts`: add `alerts` to a device, and `devicesdk deploy` sends them with the script. They belong to the version, so a rollback brings back the earlier ones. Alerts from the dashboard, the API and MCP stay as they are. The script upload of the API and of MCP has the same `alerts` field, and the **Alerts** page shows which ones come from code.
- c7635d3: Automatic rollback: when a new script version fails in its first minute (it does not load, `onDeviceConnect` throws, it blocks its thread, or it throws three times), the server goes back to the last version that worked, restarts the device and sends an alert. `devicesdk status`, the dashboard and MCP say which version failed and why. Turn it off per device with `auto_rollback`.
- 01535a9: Gallery of 26 ready-made automations (lights, climate, garden, doors and security, energy and appliances). Each has parts, the wiring for every supported board and a tested script. In the dashboard, **Gallery** installs one on a new or existing device with its alerts, Home Assistant entities and panel cards, and the script editor uses them as templates. The API has them in `GET /v1/examples`, MCP in `devicesdk_list_examples` and `devicesdk_get_example`.
- f165b5b: A new look for the dashboard: a side menu with a page for each part of a project or device, each with its own address, a light and a dark theme that you can choose, and a layout for phones. The settings page shows the state of the daily backup and can run one. The project list in the API now has the name, the description and the number of devices of each project.
- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- b6365c4: Add opt-in alerts: the server sends a webhook (optionally HMAC-signed) and/or an ntfy notification when a device stays offline, comes back online or its script fails. Configure with `ALERT_WEBHOOK_URL` / `ALERT_NTFY_URL`, tune with `ALERT_OFFLINE_DELAY_SECONDS` and `ALERT_ERROR_COOLDOWN_SECONDS`, check with `POST /v1/admin/alerts/test`, and mute a device from its Settings tab or with `alerts_muted` on the device update endpoint. A device that loses power is now marked offline within 60 seconds instead of 120.
- bca661e: More control from the dashboard, the API and MCP: a Control tab with a button for each public method of the script and the webhooks of the device, and KV entries that you can add, edit and delete.
- 15dde7f: Support for the ESP32-S3: set `deviceType: "esp32s3"`, flash it with `devicesdk flash` or from the dashboard, and update it over the network. It was tested in an emulator, not yet on a real board.
- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 2fb4d19: The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

  `devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.

- 7f53556: Update device firmware from the dashboard: the new Firmware tab of a project shows what each device runs and updates one device or all of them. `devicesdk ota status` and `ota update` accept a project without a device, and `ota sign` only needs the target.

  OTA signing now works in the Docker image: the server checks the GitHub build attestation itself instead of calling `gh`.

- 39bb6f6: The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

  A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.

- 91f4fec: Panel: a page for each project with live values, charts, buttons, switches and sliders of several devices. Also in the API (`/v1/projects/:projectId/panel`) and in MCP (`devicesdk_get_panel`, `devicesdk_set_panel`).
- 17abce6: The dashboard has a real code editor: syntax highlighting and errors marked on their line as you type (`POST .../script/check`).

  Deploying from the dashboard works again; it was always refused, because it sent no class name and the templates are TypeScript. The server now accepts one JavaScript or TypeScript file that imports `@devicesdk/core`, also through MCP, and picks the exported class when `entrypoint` is missing. The temperature and I2C templates were rewritten for commands that the firmware has.

  A command that `onDeviceConnect` waits for now gets its response at once. Before, the first one took 5 seconds and left the crons stopped until the next connection.

- 6dc0f2f: Automations with several boards in the gallery: a wireless light switch, a heater with the sensor in another room, more leak sensors for one valve, and a good night button. The dashboard asks which device does each part; the API and MCP take it in `links`. Scenarios of `devicesdk test` and `devicesdk_simulate` have pretend `devices`, and check or return the `calls` to them.
- e279983: Share a project with other accounts of the server. With view access a person sees the devices, values, logs and scripts; with edit access they also deploy, control the devices and change the settings. Only the owner deletes, shares and manages webhooks and device tokens. The dashboard, the API (`/v1/projects/:projectId/members`) and the MCP tools (`devicesdk_share_project`, `devicesdk_list_members`, `devicesdk_remove_member`) all do it.
- 517ec3f: Alerts by value: get a webhook or ntfy message when a value crosses a limit, for example temperature above 30 for 5 minutes, and another when it is back to normal. Add them in the new Alerts tab of a device, with the API or through MCP; the script does not change.
- c15655d: Flash devices from the dashboard. ESP32 boards are written straight from Chrome or Edge over USB, with the chip detected automatically; Pico boards get a ready-to-copy UF2 file.
- a5f6ff2: Change an ESP32's Wi-Fi from a phone. A device that can't join its network opens its own WPA2 network with a setup page for the Wi-Fi and server address. The dashboard's **Change Wi-Fi** button and `devicesdk wifi <device>` show its name and password. Leave the Wi-Fi name empty when flashing from the dashboard to set it up later.

  ESP32 boards can now join open Wi-Fi networks, and `devicesdk flash --host https://...` no longer writes the `https://` into the device, which kept it from connecting.

### Patch Changes

- 76e42ce: Only the owner of the server, its oldest account, can create, list and download backups. Before, every account could download one, with the data of all accounts. Other accounts now get `403 server_owner_only`, and the dashboard does not show them the backup card.
- e72a2f1: The documentation was reviewed page by page against the code: shorter, in plainer words, with corrected examples, and easier to read for AI agents. `llms.txt` starts with notes for agents. `devicesdk_docs_search` also looks at the description of each page, and shows at most two sections of one page before the other pages. The example `docker-compose.yml` uses host networking, so that boards find the server.
- 7d559ed: The CLI finds servers on your network with any name and port, and connects with HTTPS when they use it. The server announces itself as the service `_devicesdk._tcp` (DNS-SD). If there are several servers and none is called `devicesdk`, the CLI lists them and asks you to choose. The dashboard and the docs have the new logo.
- 7bd8ce6: Displays: `SSD1306` turns off pixels that were lit in an earlier command, and `NextionDisplay` sets colors, reads numbers and texts with `get`, and reports the errors of the panel. `setNumber` now refuses decimals, which the panel never accepted.

  CLI: `deploy --device` creates a new device, the smoke report of `test` has the commands, logs, state and KV, and `--json` prints only JSON in `flash`, `tls` and `ota`. `backup download --out -` refuses `--json`.

  Server: a command to a device with refused firmware answers `firmware_too_old`, `conflict` is no longer marked as safe to retry for MCP clients, a digital `getPinState` updates `gpio_pin_<n>`, mDNS does not announce the addresses of Docker, and the login works on a plain HTTP server without `SECURE_COOKIES=false`. New projects and devices have names of up to 32 characters, which is what a board can store.

## 0.6.0

### Minor Changes

- 7697809: New State tab on the device page: last-known values per entity with live
  updates from the watcher `state` frames (including the replay the server sends
  on connect) and a history chart for numeric entities (1h/12h/7d, reusing the
  metrics chart component).
- 267ac8e: Tokens page: creating an API token now selects its scopes. Read + write are pre-selected; hardware and admin are opt-in and flagged because they can actuate physical devices or take full account control. The token table shows each token's scopes, and the create dialog refuses an empty scope selection. Works against servers without scopes (the field is simply absent), and starts sending the scopes as soon as the scoped server is deployed.
- 8da6c75: Add a read-only device KV inspector:
  - `GET /v1/projects/:projectId/devices/:deviceId/kv` lists user-visible
    `DEVICE.kv` entries ordered by key with an optional case-sensitive `prefix`,
    keyset `cursor` pagination (`limit` default 50, max 100), and a 4096-byte
    value cap that truncates with `truncated: true` and `value_bytes`.
  - `GET .../kv/:key` reads one entry with the same truncation metadata and a
    generic 404 for missing or `__internal:` keys.
  - Uses the existing `read` token scope and the owner-scoped project/device
    resolver, so cross-user and cross-device access returns 404 without leaks.
    All routes are GET-only; the inspector never writes.
  - New read-only MCP tool `devicesdk_device_kv` (scope `read`) with untrusted
    value marking.
  - Dashboard device Storage tab with prefix filter, cursor load-more, value
    formatting/full-view dialog, truncation badge and a sensitive-data warning.

- fbd1d78: Add secret project environment variables and always-masked env values:
  - New migration `0042_add_env_var_secret.sql` adds `secret INTEGER NOT NULL DEFAULT 0`
    to `project_env_vars`; existing rows stay non-secret with their values intact.
  - `PUT /v1/projects/:projectId/env` accepts an optional `secret` flag (boolean for all
    vars, an array of keys, a per-key map, or `{ value, secret }` per var). Updating a
    key without the flag preserves its existing secret state. The response returns
    `count`, `keys` and `secret_keys` (never values).
  - Secret values are encrypted at rest with AES-256-GCM using an HKDF-SHA256 key
    derived from `apiTokenSecret`, with `projectId:key` bound as associated data so a
    ciphertext cannot be moved between rows. Non-secret and legacy rows remain
    plaintext. Backups store only ciphertext in the SQLite snapshot, but they also
    include `.api-token-secret` (the key material that decrypts them), so an archive
    must be treated as sensitive and encrypted when copied off the host; restore and
    the device runtime still receive the real value.
  - `GET .../env` returns `key`, `updated_at` and `secret` (still never any values).
    MCP `devicesdk_env_set` accepts the optional `secret` argument and
    `devicesdk_env_list` exposes the secret flag in its output schema.
  - Dashboard project Settings now has an Environment Variables panel that masks all
    values and lets users create, update (including the secret flag) and delete keys.

### Patch Changes

- 33d41a9: Dashboard robustness fixes:
  - The device log/metrics stream follows a device switch: ids are passed as
    refs, buffered logs and status reset, and the socket reopens for the new
    device. Duplicate log ids within one connection are dropped (reconnect
    backfill still replays), and a failed watch upgrade without a close code
    (HTTP 401 before the handshake) probes the session once and redirects to
    login instead of reconnecting in a loop.
  - Every API call has a timeout (60s, 300s for script uploads/deploys) merged
    with the caller's abort signal, kept armed while the response body is read so
    a stalled or cancelled body cannot land in the new view; metrics panels and
    the script editor abort stale requests and ignore responses for the device
    the user already left.
  - The script tab state (editor, versions, dialogs) is extracted into
    `useScriptEditor` and fully reset on device switch, so the editor can no
    longer show - or deploy - the previous device's code.
  - Router: a 401 on a stale bookmark preserves the redirect target for
    authenticated users; an unreachable server no longer presents as bad
    credentials (the guard re-probes on the next navigation and offers a Retry),
    login redirects respect `VUE_ROUTER_BASE`, and `redirect_uri` targets must be
    `http(s)` URLs.
  - Token pages surface load failures with a retry banner, and token/snippet
    copy only reports success after the clipboard write resolves.

- 5144e9e: Fix the dashboard Playwright E2E harness: the Bun API server is now started
  with `DEVICESDK_ALLOW_PLAINTEXT=1` so the local HTTP test setup still boots
  after the TLS P4 plaintext guard.
- f1dcfaf: Store session tokens as HMAC-SHA256 hashes instead of plaintext. Session lookup and logout hash the presented cookie value, so a database dump no longer yields replayable sessions. Migration 0032 deletes existing sessions (one-time re-login) because SQLite cannot re-hash them in place. The dashboard e2e seed mirrors the hash for its fixture session.
- b820125: Password-confirmed destructive actions:
  - New `POST /v1/auth/change-password` verifies the current password (argon2id),
    rejects a no-op change, and revokes every other session while keeping the
    one that performed the change (CLI/API tokens are left alone).
  - `DELETE /v1/user/me` now requires the account password in the body, so a
    stolen session alone cannot destroy the account. A user row without a
    password hash is rejected with the same 401 rather than crashing.
  - Both endpoints are rate-limited (10/min) before authentication runs; the
    `/v1/user/me` limit is scoped to `DELETE` so the dashboard's per-page-load
    `GET` is unaffected.
  - Dashboard: an Account page "Change Password" form (current/new/confirm) and
    a password field in the delete-account dialog, showing "Password is
    incorrect." on a 401 instead of redirecting to login. A dead session is
    reported as an expired session (never as a wrong password), the success
    notice says API/CLI tokens remain valid, and the new-password maximum matches
    registration (256).

## 0.5.0

### Minor Changes

- eefbd27: The device details page now shows the firmware version and device type a device is running (from the new firmware-version handshake), with an `Unknown` fallback for legacy firmware that does not report a version.

## 0.4.3

### Patch Changes

- 99ed8dc: Remove the legacy `docs/public/` directory and the `apps/website` `/docs/` mount. Documentation now lives exclusively in `apps/docs` and is served from `https://docs.devicesdk.com`. The marketing site redirects all `/docs/*` URLs to the new subdomain with the path preserved, and the API reference stays on the main site at `/api/`. The server docs FTS index, README, and hardcoded docs links across the codebase are updated to point to the new docs location.

## 0.4.2

### Patch Changes

- 321ef7e: Fix account page crash when user object is missing usage/limits after login. The auth store now fetches the full user profile after login/register so usage and limits fields are always populated.

## 0.4.1

### Patch Changes

- 53f67d9: chore: OSS readiness phase 3 - fix personal email, remove early-access page, update stale SaaS-era content

## 0.4.0

### Minor Changes

- 6d0a71b: DeviceSDK is now a self-hosted, open-source platform. The Cloudflare-hosted
  backend (`apps/api`) is replaced by `@devicesdk/server`, a single Bun process
  (Hono + bun:sqlite + filesystem storage) that serves the REST API, device and
  watcher WebSockets, and the dashboard UI on one port, distributed as a Docker
  image (amd64 + arm64).
  - Server: in-process device runtime replaces Durable Objects (same watch
    protocol, command acks, connection-gated crons, per-device KV, inter-device
    RPC); local email/password accounts replace Google OAuth; usage metrics in
    SQLite replace Analytics Engine; plans/tiers/daily message limits removed.
  - Dashboard: local login/registration with first-run setup; served
    same-origin by the server; cost/billing UI removed.
  - CLI: no default cloud endpoint - connect with `devicesdk login --host
http://<server>:8080` (stored in credentials) or `DEVICESDK_API_URL`.
  - Firmware: Pico gains plain `ws://` support when the host has an explicit
    port (ESP32 already had it); binaries now publish to rolling GitHub
    Releases instead of R2.
  - License: AGPL-3.0-only.

### Patch Changes

- 7cffbef: Audit Batch 02 - Auth & Token Hardening
  - Drops the legacy plaintext `tokens.token` column after clearing any residual values.
  - Replaces unsalted SHA-256 token storage with HMAC-SHA-256 using a server-side secret (`API_TOKEN_SECRET`); legacy SHA-256 hashes remain verifiable during the transition.
  - Persists an auto-generated API token secret under `DATA_DIR` when `API_TOKEN_SECRET` is not provided.
  - Increases CLI access/refresh token entropy from 16 bytes (128 bits) to 32 bytes (256 bits).
  - Purges expired `cli_tokens` rows in the janitor.
  - Updates dashboard E2E seed fixtures to use `token_hash`/`last_four` now that `tokens.token` is removed.

- f724c46: Migrate CLAUDE.md and `.claude/skills/` to `AGENTS.md` and OpenCode-compatible `.opencode/skills/` and `.opencode/commands/`. `devicesdk init` now scaffolds `AGENTS.md` only (no longer `CLAUDE.md`), and MCP docs mention OpenCode alongside Claude and Cursor. Also hardens CI: dashboard E2E tests retry once in CI, pnpm install is retried after clearing the store, release builds have Bun available, and firmware rolling releases recreate immutable releases.
- 02b3ce3: Remove leftover Cloudflare tooling from the self-host pivot. None of these were
  reachable anymore after the move off Workers/Pages/R2; they only confused the
  build surface and a publicly-shipped author field.
  - **dashboard**: dropped the `wrangler pages deploy` script and the unused
    `wrangler` devDependency (the SPA is served by the Bun server now), and fixed
    the `author` email that still pointed at a `@cloudflare.com` address.
  - **firmware-esp32 / firmware-pico**: removed the dead `publish` scripts that
    uploaded binaries to the R2 `devicesdk-firmwares` bucket, plus the now-unused
    `wrangler` dependency. Firmware ships via rolling GitHub Releases
    (`gh release upload` in `firmware-*.yml`) and the Docker bundle.
  - **website**: deleted the stale `inputs/*.md` marketing drafts that still
    described the product as "Cloudflare-native" (Workers/Durable Objects/D1/R2).
    They predated and were superseded by the self-host content rewrite, and were
    not consumed by the Hugo build.

- 3a72934: Self-host release readiness pass
  - Added `KNOWN_NOT_ISSUES.md` documenting the npm Trusted Publishers release setup.
  - Fixed dashboard token snippet and redirect allow-list for custom self-hosted origins.
  - Added `apps/server/.env.example` and a `TRUST_PROXY` setting so rate limiting safely handles reverse proxies.
  - Removed stale cloud-era wording from `@devicesdk/core`, the CLI `init` template, and `examples/AGENTS.md`.
  - Corrected OTA firmware claims in docs until the feature ships.
  - Updated `TROUBLESHOOT.md` to reference self-hosted dashboard URLs and generic proxy/CDN guidance.
  - Added `data/` directories to `.gitignore`, pinned the Bun version in `Dockerfile` to `1.3.14`, and renamed `durableObjectStub.ts` to `deviceHandle.ts`.
  - Documented the intentionally skipped migration `0003` in `apps/server/migrations/README.md`.

## 0.3.0

### Minor Changes

- 0cb8db2: Dashboard UI/UX, accessibility, and resilience overhaul from a full audit:
  - **Error & loading states:** Project and Device detail pages now render a real error state (with Retry / Back) instead of a permanently blank page on a failed load or bad URL; metrics charts distinguish "error" from "no data"; the boot sequence shows a splash instead of a blank white screen.
  - **Real error messages:** the API client now throws a typed `ApiError` (distinguishing network failures from auth/HTTP errors), and pages surface the server's actual message ("slug already taken", "limit reached") instead of generic "Failed to …" text. A transient network blip on the auth probe no longer logs the user out.
  - **Safer destructive actions:** version rollback now confirms and disables while in flight; delete-account has a loading state; pagination is capped so a bad `has_more` can't wedge a list.
  - **Live-stream resilience:** `useDeviceStream` redirects to login on an auth-class WebSocket close (instead of reconnecting forever against a dead session), is revivable after `disconnect()`, and surfaces a "Reconnecting…" indicator.
  - **Dark mode:** full dark theme via the existing CSS-variable tokens + Quasar `dark: 'auto'`.
  - **Accessibility:** per-route document titles, a skip-to-content link, keyboard-operable table rows, aria-labels on icon-only buttons, chart text alternatives, and re-enabled pinch-zoom.
  - **Token dialog:** ported to the design system (works in dark mode) with a copy-before-close safeguard for the one-time secret.
  - **Cleanup:** removed the dead axios boot layer (and the `axios` dependency), the unused IndexPage stub, a redundant project-edit dialog, and a permanently-empty stat; restyled the 404 page to match the app; added per-route titles; race-guarded detail fetches with `AbortController`.

## 0.2.0

### Minor Changes

- ff1b736: Add usage-metrics charts to the dashboard, backed by the metrics API:
  - **Device page → Metrics tab:** message-in/out totals, connected time, and estimated cost for the device, plus a received-vs-sent line chart with a 1h / 12h / 7d window toggle.
  - **Project page → Analytics tab:** project-wide message and estimated-cost totals, a one-line-per-device "messages per device" chart (so the heaviest consumers stand out), a 30-day estimated-spend bar chart, and a top-consumers table.

  Adds `echarts` + `vue-echarts` (tree-shaken registration in `lib/echarts.ts`), a pure `lib/metricsFormat.ts` (count/bytes/USD/duration formatters and chart-option builders), and a `metricsService`. All figures are sampled estimates and the UI labels them as such.

## 0.1.6

### Patch Changes

- 0334095: Audit cleanup (correctness, tech-debt, deps, CI):
  - **dashboard:** fix a watcher-WebSocket reconnect storm in `useDeviceStream` - `onerror`+`onclose` both fired the reconnect handler, scheduling duplicate reconnects and leaking the first timer (which `disconnect()` could then no longer cancel). Each socket now reconnects at most once per drop.
  - **api:** script-validation `400`s now include the canonical `error` string (alongside the structured `errors`), so `devicesdk deploy` surfaces the real validation messages instead of a generic "Request failed with status 400".
  - **cli:** `dev` now scans for a genuinely-free fallback port instead of picking one random port that could itself be in use; the Linux `lsblk` volume parser no longer truncates labels/mountpoints containing `=`; `logs --tail` bounds its `seenIds` dedup set in long-running sessions.
  - **core/api/cli:** centralized the script-size limit as `MAX_SCRIPT_SIZE_BYTES` in `@devicesdk/core`, consumed by the API upload validation and the CLI pre-deploy check (one source of truth).
  - **firmware (esp32 + pico):** fix `i2c_write` on real hardware - the handlers required a base64 string, but the SDK sends (and `i2c_batch_write`/SPI accept) a hex-string array, so writes were silently dropped on a device. Both handlers now parse the hex-string array.
  - **dashboard:** removed unused Quasar scaffolding; de-duplicated the `normalizeTimestamp`/`formatDate` helpers into `lib/time.ts`.
  - **api (security):** bumped `hono` 4.10.7 → 4.12.23 (clears several advisories; the affected JWT middleware is unused) and pinned `chanfana` to exact `3.3.0` to match its patch target. Also bumped `@sentry/cloudflare` and (dashboard) `axios` to latest.
  - **repo/CI:** untracked the vendored ESP-IDF `managed_components/` (re-fetched at build time via `idf_component.yml`); added minimal `permissions: { contents: read }` to `ci.yml`/`deploy.yml`; SHA-pinned all third-party GitHub Actions; bumped `turbo`; reconciled the ESP-IDF version in docs to match CI (`v5.5.1`).

## 0.1.5

### Patch Changes

- 660920d: May 2026 audit follow-up - security, observability, and tech-debt cleanup.

  **`@devicesdk/api`**
  - Fix: dropped user-worker events (transient retries past `MAX_USER_EVENT_ATTEMPTS`, persistent SyntaxError / missing-script failures) now report to Sentry with `userId` / `projectId` / `deviceId` / `versionId` context. Previously they hit `console.error` only and operators had no signal that a user's device had stopped processing events.
  - Internal: new `foundation/logger.ts` wraps `@sentry/cloudflare` so errors auto-capture and info/warn add breadcrumbs. ~30 ad-hoc `console.*` sites in API code now route through it.
  - Internal: removed the deprecated `GET /v1/projects/:projectId/devices/:deviceId/logs/stream` SSE endpoint (deprecated May 2026). Verified no remaining consumers - both the CLI and dashboard moved to the watcher WebSocket. The `streamLogs()` method and in-memory `logWatchers` Map were dropped from the Device DO.
  - Internal: extracted `enqueueUserWorkerEvent` / `drainPendingUserWorkerEvents` from `device.ts` into a new `userEventQueue.ts` module so the queue logic is testable without spinning up the full Durable Object.
  - Internal: extracted `persistAndBroadcastLog` / `fetchRecentLogs` / `emitStatusEvent` / `broadcastToWatchers` / `broadcastStateFromMessage` from `device.ts` into a new `logStreaming.ts` module. `device.ts` is down from 1633 → 1316 LOC (still over the 700 LOC bar; further slimming is roadmapped).
  - Test infra: vitest coverage thresholds set to lines 70 / statements 70 / functions 75 / branches 55, derived from the 2026-05-10 baseline. Added a node-environment `tests/vitest.unit.config.mts` with the first unit test (`tests/unit/userEventQueue.test.ts`) that mocks `foundation/logger` to assert the dropped-events Sentry contract on both drain failure branches.

  **`@devicesdk/core`**
  - Internal: split the 985-LOC `src/index.ts` into focused modules (`commands.ts`, `responses.ts`, `runtime.ts`, `identity.ts`, `ha.ts`, `entrypoint.ts`); `index.ts` is now a barrel that re-exports everything. The package's `exports` map is unchanged, so consumers see identical types.

  **`@devicesdk/cli`**
  - Internal: split the 850-LOC `src/api.ts` into per-resource modules under `src/api/` (auth, projects, devices, scripts, tokens, commands, envVars, entities, logs, plus a shared helpers module). `src/api.ts` is now a one-line re-export shim, so existing `from "../api.js"` imports keep working unchanged.
  - Test infra: new `tests/` folder with vitest scaffolding plus first opinionated tests for `whoami` and `logout` (existing co-located `src/*.test.ts` tests still run alongside).
  - Internal: narrowed several `any` casts (request response parsing, login error narrowing).

  **`@devicesdk/dashboard`**
  - Add: global Vue error + warning handlers wired through a new `boot/error-handler.ts`. Without this, an exception in a component render or watcher silently kills the UI subtree and the user sees a blank page; now uncaught errors surface as a Quasar Notify toast.
  - Internal: extracted the inline `scriptTemplates` list and ~300-LOC `templateCode` map out of `DeviceDetailsPage.vue` into `src/lib/scriptTemplates.ts`, getting the page from 943 → 629 LOC (back below the 700-LOC ceiling).
  - Internal: replaced `: any` boot-file params with `{ app: App }` shapes; the `useAuth` boot file's `app.$pinia` access uses a narrow cast instead of `any`.
  - Test infra: vitest coverage configured (measurement only, no thresholds yet). New `tests/unit/errorHandler.spec.ts` covers the error-handler boot file (Error → Notify toast, non-Error fallback, warnHandler is console-only).

  **`@devicesdk/simulation`**
  - Test infra: vitest coverage configured (measurement only, no thresholds yet).

  **Repo-wide**
  - New: husky + lint-staged pre-commit hook automates the `pnpm lint` step from CLAUDE.md so it can no longer be bypassed.
  - CI: Playwright browsers cached in the dashboard E2E job in `ci.yml` (saves ~30s per E2E run when warm).
  - New: `roadmap.md` at the repo root tracks the audit's bigger-investment items + the per-tab component split that was deferred from the DeviceDetailsPage refactor.

- 7e66d0f: Infra and quality improvements (no user-visible changes):
  - **API metrics** - emit Analytics Engine data points for command RPC latency, user-script init time, and Worker Loader failures. New `ANALYTICS` binding declared in `apps/api/wrangler.jsonc` (top-level + `env.production`); thin wrapper at `apps/api/src/foundation/analytics.ts` with three event kinds (`command_rpc`, `script_init`, `loader_failure`) using `event_kind` as the index for cross-cutting queries. Safe with the binding undefined (local dev / tests no-op).
  - **`@devicesdk/core` unit tests** - add `vitest` to the package with runtime tests for `I2cDevice` and `SSD1306` (constructor defaults, the `esp32c3OledVariant` factory, pixel ops, drawing primitives, sparse encoding) and type-level guards for the `DeviceCommand` / `DeviceResponse` discriminated unions, including the `payload.mode`-discriminated `PinStateUpdate`. Wired into root `pnpm test` and `turbo run test`.
  - **Pico firmware host tests in CI** - the existing gtest suite under `firmware/pico/test/` (base64, i2c command handlers, display update, ws client) is now built and run in `.github/workflows/firmware-pico.yml`, mirroring the ESP32 pattern. The `build` job depends on `unit-tests` so a regression blocks the firmware build.
  - **Workflow consolidation** - `dashboard-tests.yml` is merged into `ci.yml` as `Component Tests` and `E2E Tests` jobs (gated on PR events, matching prior behavior). Old workflow file removed. Branch protection: required-status-check names change from `Dashboard Tests / *` to `CI / *` - update settings post-merge.
  - **PR preview deploys** - new `.github/workflows/preview-deploys.yml` publishes per-PR preview URLs for the dashboard and website using `wrangler versions upload --tag pr-N`, gated on changed paths. Each preview posts (and updates) a sticky PR comment with the URL. Website's `preview_urls` flag flipped to `true` to enable preview URL emission; production traffic still routes via the custom domain.

## 0.1.4

### Patch Changes

- 71aedb1: **Manual migration required:** in every `devicesdk.ts`, rename the `entrypoint:` field to `className:`. There is no alias - `devicesdk build/dev/deploy/flash` will fail fast with a rename hint until the file is updated. Also rename `pin_state` → `pin_state_update` if you have firmware older than this release flashed to a device.

  Consolidated DX refactor - closes a half-dozen first-day pit-of-failure traps in the scaffold/build/flash flow:
  - **@devicesdk/cli (BREAKING)**: rename the device config field `entrypoint` → `className`. The old field name was misleading (it sounds like a file path; it was actually a class name). No alias - projects that still reference `entrypoint` get a clear migration error from config parse. The scaffold (`devicesdk init`) now writes `main`, `className`, `deviceType`, and `wifi` placeholders together, producing a config that validates out of the box. Wifi placeholders (`YOUR_WIFI_SSID`, `YOUR_WIFI_PASSWORD`) are rejected at config parse so you can't accidentally deploy with the scaffold defaults.
  - **@devicesdk/cli**: scaffold templates now use named exports (`export class Device extends DeviceEntrypoint`). The Worker bundler imports user classes by name; a `export default class` produced a confusing "No matching export" error at deploy time. `devicesdk build` now validates the user file's exports up front and surfaces a tailored fix-up hint when the named export is missing.
  - **@devicesdk/cli**: scaffold `tsconfig.json` no longer sets `rootDir: "./src"` - that conflicted with `include: ["devicesdk.ts"]` (a root-level file) and broke `tsc --noEmit` on a fresh project.
  - **@devicesdk/cli + @devicesdk/api**: `devicesdk flash` now surfaces a tailored error when the API has no firmware artifact published for a Zod-accepted device_type. The API returns `code: "FIRMWARE_NOT_PUBLISHED"`; the CLI prints "Firmware for X is not yet published" with a build-from-source pointer instead of a bare 404.
  - **@devicesdk/core**: `PinStateUpdate` is now a discriminated union by `payload.mode` - digital reads carry `value: "high" | "low"`, analog reads carry `value: number`. Aligns the typed contract with what firmware actually emits. Firmware (Pico + ESP32) now emits the `pin_state_update` discriminator that types and consumers (DO broadcaster, dashboard) already expected; the previous `pin_state` mismatch silently dropped state events.
  - **@devicesdk/core**: ship `SSD1306.esp32c3OledVariant()` static factory - the 72×40 0.42″ panel always needs `columnOffset: 28`. Replaces the magic-number copy/paste in the docs.
  - **@devicesdk/website**: ESP32-C3 docs use the new `SSD1306.esp32c3OledVariant()` preset and note that the prebuilt `esp32c3-client.bin` may not be promoted yet (build from source in the meantime).
  - **@devicesdk/dashboard**: dashboard temperature template narrows on `payload.mode === 'analog'` to type-check against the new `PinStateUpdate` union.

## 0.1.3

### Patch Changes

- c19ce77: Logs-quota runaway fix + layered rate-limit defense:
  - **@devicesdk/api (breaking)**: deprecate `GET /v1/projects/:projectId/devices/:deviceId/logs` - the endpoint now returns `410 Gone` with `Link: …/watch>; rel="alternate"` and `code: "LOGS_DEPRECATED"`. The corresponding DO RPC `BaseDevice.getLogs` throws on call. A stale CLI `--tail` polling loop in May 2026 burned the daily Durable Object rows-read free-tier quota in ~5 hours each day; the polling pattern is now structurally impossible.
  - **@devicesdk/api**: watcher WebSocket (`/watch`) gains `?backfillLimit=N&backfillLevel=warn` query parameters. On connect the server emits up to N replay frames (`{ event: "log", data, replay: true }`, oldest-first) followed by a single `{ event: "history_complete" }` marker, then live broadcasts as before. One SQL scan per connection instead of per HTTP poll.
  - **@devicesdk/api**: add `TieredCache` (`caches.default` L1 → KV L2 with back-fill) and a single `CACHE` KV namespace. Two consumers: `userBlockListMiddleware` (mounted post-auth - 429s blocked users at the edge of the worker without touching D1 or the DO) and `authCache.ts` (caches `authenticateUser` lookups for 60 s, dropping ~95% of D1 reads per request on active tokens). Logout / onboarding completion / account-deletion request all invalidate the entry.
  - **@devicesdk/api**: when the per-user rate limit fires, also write a 1-hour cross-route block to `CACHE` so subsequent requests 429 immediately. Per-user rate limit is now scoped to `/logs` only (other routes are protected by tier limits inside their handlers and the WAF rule below).
  - **@devicesdk/cli (breaking)**: `devicesdk logs` and `devicesdk logs --tail` now use the watcher WebSocket exclusively. Both modes accept `--lines` and `--level`; the polling loop is gone. `--tail` reconnects with exponential backoff (1 s → 30 s) and bails with a non-zero exit code after 5 consecutive failures.
  - **@devicesdk/dashboard**: device logs panel migrates to WS-only. `useDeviceStream` accepts `{ backfillLimit, backfillLevel }` and exposes a `historyLoaded` ref; the panel shows a "Loading recent logs…" spinner until `history_complete` fires. The "Live" toggle and "Load More" button are removed - backfill + live are one stream.
  - **@devicesdk/website**: documents the manual Cloudflare WAF rate-limit rule under `docs/internal/operations/cloudflare-waf.md` and the new auth-cache / block-list architecture in CLAUDE.md.

  **Manual deploy steps** (also in the PR description):
  1. KV namespace IDs are already in `apps/api/wrangler.jsonc` (created in this branch).
  2. Apply the WAF rule per `docs/internal/operations/cloudflare-waf.md`.

- 7357c22: Upgrade `vitest` 3.2.4 → 4.1.5 and `@cloudflare/vitest-pool-workers` 0.11.1 → 0.15.2 across the monorepo:
  - **`apps/api/tests/vitest.config.mts`** rewrite for the new pool-workers shape: imports `defineConfig` from `vitest/config` and the `cloudflareTest` Vite plugin from `@cloudflare/vitest-pool-workers` (the `/config` subpath was removed, and `defineWorkersConfig` no longer exists). The wrangler `configPath` is now resolved relative to the project root, so it's passed as an absolute path. Test miniflare `compatibilityDate` synced to `2026-04-24` to match `wrangler.jsonc`.
  - **Test isolation regression** caused by removal of `isolatedStorage`: D1/KV/Cache writes now persist between `it()` blocks within a file. Added per-suite cleanup in `tokens.test.ts`, `scripts.test.ts` (with the inner `beforeAll` script-upload blocks converted to `beforeEach` so they re-seed after the wipe), and `devices.test.ts`. `blockList.test.ts` and `rateLimitBlock.test.ts` now also purge the matching `caches.default` Request after deleting from KV - `TieredCache` writes to both layers, and L1 staleness was tripping the path-scoped middleware test.
  - **`packages/cli/src/commands/logs.test.ts`**: vitest 4 rejects arrow-function implementations passed to `vi.fn()` when the mock is invoked with `new`. The `ws` mock now references a top-level `function` declaration (which biome leaves untouched) instead of an inline arrow.
  - **`apps/dashboard/package.json`**: `vitest` aligned to the workspace catalog so all three test-using packages share one version.
  - **catalog bumps** in `pnpm-workspace.yaml`: `vitest`/`@vitest/runner`/`@vitest/coverage-istanbul`/`@vitest/snapshot` → `^4.1.5`, `wrangler` → `^4.87.0`. `@cloudflare/workers-types` → `^4.20260501.1` in `apps/api`.

  No production-runtime behavior changes; this is dev-tooling only.

## 0.1.2

### Patch Changes

- 769f12d: Swap the DeviceSDK logo to the new chip-braces mark (DIP silhouette with `{ }` braces on the die). Three coordinated SVG variants from the brand package are now wired up:
  - **Containerized favicon** (rounded-black square w/ white chip) - serves `apps/website/static/logo.svg` (browser tab, `/api/docs` favicon, OG card source) and `apps/dashboard/public/favicon.svg` (browser tab, in-app header, drawer, login page).
  - **Inverse mark** (white chip, transparent bg) - serves `apps/website/assets/logo.svg`, rendered in the website's dark navbar and footer.
  - **Primary mark** - stored at `.brand/` alongside the full brand spec HTML for future use.

  Also:
  - Inline the OG-card logo SVG directly in `apps/website/generate-og.js` so social-card regeneration no longer fetches `https://devicesdk.com/logo.svg` at build time.
  - Delete 46 stale pre-rendered OG PNGs under `apps/website/static/og-images/` - they regenerate on the next `pnpm build --filter @devicesdk/website` with the new mark.
  - Remove the dead lightning-bolt fallback branch in the website `header.html` / `footer.html` Hugo partials; the logo resource has existed for some time.

## 0.1.1

### Patch Changes

- fe1bad8: Replace stub script templates in the dashboard with working examples covering blink, temperature monitoring, I2C sensor reading, PWM motor control, button LED toggle, and GPIO input monitoring.

## 0.1.0

### Minor Changes

- bc3493a: Add device logging pipeline: console.log/info/warn/error/debug in user device scripts are automatically captured, persisted to per-device storage, served via GET /v1/.../logs endpoint, and displayed in dashboard Logs tab.

  Breaking: removed `LoggerInterface` and `LOGGER` from `UserWorkerEnv` in `@devicesdk/core`. Use `console.log`/`console.info`/etc. instead of `this.env.LOGGER.info()` - logging is now handled transparently via console override.
