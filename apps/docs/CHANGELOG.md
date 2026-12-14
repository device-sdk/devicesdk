# @devicesdk/docs

## 0.3.0

### Minor Changes

- 7d64d27: MCP: action control for agents (plans/016 F2.3).
  - Per-credential MCP rate limits with fixed one-minute windows: one bucket per
    tool class (`read` 120/min, `write` 30/min, `hardware` 20/min) plus one for
    every `/mcp` request (240/min), configurable with `MCP_RATE_LIMIT_*_PER_MIN`
    (0 disables a bucket). Over budget returns `rate_limited` (retryable, with
    `details.retry_after_seconds`) or HTTP 429 with `Retry-After`.
  - `devicesdk_send_command` classifies every command (`read`, `actuate`,
    `disrupt`); disruptive commands (`reboot`, `watchdog_configure`) require
    `confirm: true` and otherwise return a plan. `dry_run: true` validates
    connectivity/capabilities and returns the effects without touching the
    device.
  - `devicesdk_upload_script` and `devicesdk_deploy_version` return a plan and
    require `confirm: true` when the device is connected (they restart it);
    `dry_run` validates the script (syntax, entrypoint, size) or the target
    version without storing or deploying anything.
  - Scopes are now also checked inside the tool layer, so plans cannot bypass the
    scope the REST route would enforce.
  - The REST `/command` route keeps its scope check and no confirm flag (audited
    in F2.3): confirm is an agent UX guard, the scope is the control.

- 52e4671: MCP: agent-first tool contracts (plans/016 F2.1, F2.2, F2.6).
  - `initialize` now returns an `instructions` block: token scopes and how to
    obtain more, a warning that device data (logs, KV, env values, state) is
    untrusted input, that physical actions need confirmation, that project/device
    ids are slugs, and where to read the docs.
  - Every tool answers with one error envelope
    `{code, message, hint, docs, retryable, details}` (`isError: true`), mapped
    from the REST 400/401/403/404/409/429/503/504 responses to stable codes
    (`insufficient_scope`, `device_offline`, `firmware_too_old`,
    `command_not_supported`, `handshake_incomplete`, `rate_limited`,
    `invalid_slug`, `not_found`, ...). Each code links to a new error page.
  - Every tool now declares `outputSchema`, returns `structuredContent` plus the
    same JSON as text, and carries complete annotations (`title`, `readOnlyHint`,
    `destructiveHint`, `idempotentHint`, `openWorldHint`).
  - `onewire_search`, `onewire_read_temp` and `dht_read` are covered by contract
    tests on both the MCP tool and REST validation, including the firmware
    capability gate.

- 0c3e7da: MCP: complete the tool catalogue with the REST-backed lifecycle tools
  (plans/016 F2.4, catalogue 5.1).
  - New: `devicesdk_create_project`, `devicesdk_update_project`,
    `devicesdk_create_device` (result carries the flash instructions),
    `devicesdk_update_device`, `devicesdk_get_script_version` (a version or the
    current script), `devicesdk_get_entities`, `devicesdk_deploy_batch`,
    `devicesdk_device_token_rotate` and `devicesdk_diagnostics`.
  - Renamed/merged, no aliases: `devicesdk_device_metrics` +
    `devicesdk_project_metrics` -> `devicesdk_metrics` (deviceId optional);
    `devicesdk_list_script_versions` -> `devicesdk_list_versions`.
  - Delete branches (`action: "delete"` on update_project/update_device) and
    token rotation need the `admin` scope and `confirm: true`; without confirm
    they return a plan. `deploy_batch` always needs confirm (connected devices
    restart) and validates every script on `dry_run`.
  - `devicesdk_diagnostics` aggregates status, capabilities, deployed version,
    the 10 latest error and 10 latest warning lines and metrics in one call (5
    REST reads, charged as 5 read units); firmware telemetry (heap, RSSI, uptime,
    reset reason, queue depth) is null with a note until F4, and `current_script`
    is null on a device with no deployed script.
  - `devicesdk_get_script_version` caps script source at 64,000 characters with
    `characters`/`offset`/`truncated`, and returns a successful
    `{version_id: null, script: null}` when nothing is deployed instead of a 404.
  - Device-derived payloads (logs, entities, script source, diagnostics errors and
    warnings) are marked `content_trust: "untrusted"` with `untrusted_fields`.
  - `deploy_batch` is bounded (max 100 devices and 4 MB of script per call,
    validated before parsing) and its entrypoint uses the same JS identifier rule
    as the REST route; neither it nor token rotation is idempotent, and rotation
    gets its own low `admin` rate-limit bucket (`MCP_RATE_LIMIT_ADMIN_PER_MIN`).
  - Delete/rotate plans verify the resource exists when the token can read and
    spell out the cascade, including best-effort blob cleanup.
  - Every new tool has an outputSchema, complete annotations, a declared scope
    and rate-limit class; argument-dependent branches (delete, metrics, script
    read, diagnostics' extra reads) are covered by the route-scope parity test.
    `openWorldHint` remains true only for `send_command`.

- 367b96d: MCP: project/device resources, firmware target matrix and agent playbooks
  (plans/016 F2.7, section 5.2).
  - New resources: `devicesdk://projects/{slug}` (summary + devices),
    `devicesdk://projects/{slug}/devices/{slug}` (state, firmware, capabilities,
    deployed version metadata, entities; no env values, tokens or script body)
    and `devicesdk://firmware/targets` (targets, pinned image assets and the
    platform command vocabulary, generated from FIRMWARE_FAMILIES,
    DEVICE_TYPES and DEVICE_COMMAND_TYPES).
  - Resources check the `read` scope in list and read, spend the read rate-limit
    bucket, cap output (32k chars, entity list truncation), mark device text as
    untrusted and read through the caller's own credential, so a URI cannot
    expose another account.
  - New prompts `debug-device`, `deploy-script` and `onboard-device`: slug-
    validated arguments, free text embedded as JSON-quoted data, and only tools
    that exist in the catalogue (unit-tested against it).
  - Instructions and the MCP docs cover the new resources and prompts.

### Patch Changes

- a2b8341: Add the DeviceSDK Claude Code plugin and marketplace: seven end-user skills, a
  `device-doctor` agent, and a safe MCP configuration that prompts for the server
  URL and an optional scoped API token. Agent skills now live in the plugin and
  are mirrored into the agentskills.io manifest at build time. Add "Claude Code
  plugin" and "Agent setup" docs, `SoftwareApplication` and `FAQPage` structured
  data, and refresh the llms files for the current MCP catalogue.
- 147e6bc: Make the CLI agent-friendly end to end: `--json` on every command with a stable
  `{ok, command, data}` / `{ok, command, error}` stdout envelope, NDJSON events for
  long-running commands, actionable `hint` fields, non-interactive `login` and
  `inspect`, and a strict `init --json --yes`. `init` also writes a richer
  `AGENTS.md` plus an `opencode.json` MCP config, and the docs/website llms files
  now point at `/mcp`, static tokens, and the CLI JSON contract.
- 3fd0f92: Add a headless device-script harness and `devicesdk test`, plus a typecheck
  gate on `build`/`deploy`.
  - `@devicesdk/core/harness` loads a `devicesdk build` bundle (or a class) with
    fake `DEVICE`/`DEVICES`/`VARS`, in-memory KV with the `__internal:` rule,
    programmable command responses and capability gating, emitted-state capture,
    console capture with levels, a controllable UTC cron clock, and a shared RPC
    registry with the server's depth limit. Works in both Bun and Node.
  - `devicesdk test [device]` runs a smoke pass (connect + each cron once) or a
    `tests/<device>.scenario.ts|json` scenario, with the standard `--json`
    envelope and a new stable exit code `7` (`test_failed`).
  - `build`, `deploy` and `test` typecheck the project with the project's own
    `typescript` before bundling/uploading. Errors include
    `file:line:column TSxxxx`, are exposed as `error.details.diagnostics` in JSON
    mode, and fail before any upload. `--skip-typecheck` opts out when the
    project has no TypeScript toolchain.
  - `init` now generates a `typecheck`/`test` script, a DOM-enabled tsconfig, an
    example scenario, and an updated `AGENTS.md`.

- 16d48a3: Add `devicesdk_simulate`: run a device script with no hardware, network or
  database, and see what it would do.
  - New MCP tool `devicesdk_simulate` (`write` scope, because it executes code)
    simulates the deployed script or a new bundle against ordered
    `connect`/`disconnect`/`message`/`tick`/`call` steps, with optional `vars`,
    programmable `commandResponses`, `capabilities` and `timeoutMs`. It returns
    the logs, commands the script would send, emitted state, final KV, per-step
    errors and duration; every script-produced field is marked
    `content_trust: "untrusted"`.
  - Execution policy (`SIMULATE_SANDBOX`, `SIMULATE_INLINE`): `auto` (default)
    allows inline scripts only when bubblewrap passes a startup self-test, and
    then runs them under `--unshare-all` (pid/net/ipc/uts/mount), `--die-with-parent`,
    a cleared environment, a size-capped `/tmp` tmpfs and read-only mounts of only
    the bun binary, system libraries and the generated harness bundle; there is no
    `/proc` of the server, no `DATA_DIR`/home/`/srv` and no network. The startup
    self-test checks those isolation properties, not just startup. Without a
    usable sandbox (the normal case in Docker), inline is disabled and only the
    deployed script runs with full OS-user access, as in production. There is no
    seccomp filter. `off` disables the tool; `unsafe` is an explicit opt-in
    to run inline code without a sandbox. `SIMULATE_INLINE=false` keeps
    deployed-only mode.
  - Every mode uses a separate Bun child process as a session leader: hard
    timeout (default 5 s, max 15 s), process-group/descendant kill, a cgroup
    with MemoryMax/MemorySwapMax=0/TasksMax=64 when a user systemd is available
    (RLIMIT_AS and a per-run `ulimit -u` = current uid tasks + 128 otherwise,
    with a logged warning), CPU/file/socket limits, a per-run 0700 HOME/TMPDIR
    removed afterwards, minimal environment, capped output and throwing stubs for
    `fetch`/`WebSocket`/`XMLHttpRequest`/`EventSource`/`Bun.spawn`.
  - Child reports are validated with zod and copied field by field; identity and
    trust fields are set after the child result. stderr is path-redacted. One
    simulation per credential and two per server; `simulation_disabled` and
    `simulation_inline_disabled` errors explain the three modes.
  - Two simulations run concurrently; further calls return `rate_limited`.
    New error codes `simulation_timeout` and `simulation_failed` are documented.
  - `@devicesdk/core/harness` exports `executeHarnessStep`, shared by the CLI
    `devicesdk test` runner and the server tool. `init` AGENTS.md, MCP
    instructions and the `deploy-script` prompt now point at simulate, and the
    harness records the timestamp on every command.

- 7e8928b: `devicesdk dev` now runs device scripts on the server's shared engine in a
  worker thread, replacing the workerd runtime; the simulation UI is served
  from a local HTTP/WebSocket server.
  Crons, KV, DEVICES RPC, console/log/state capture and command validation now
  match `devicesdk test`/`simulate`. A synchronous loop is killed and restarted
  by the worker watchdog; async throws are contained. `.dev.vars` still feeds `VARS`, and `fetch` uses Node's
  global fetch. There is no per-device memory isolation and KV is in-memory
  (reset on reload), documented in the dev guide.

  A blocked script is detected by a worker heartbeat (default 10 s, `--block-timeout`/`DEVICESDK_DEV_BLOCK_TIMEOUT_MS`); the worker is killed and restarted. The dev server binds loopback only and validates Host/Origin.

  `dev_started` now reports `http://127.0.0.1:<port>` (loopback-only bind) instead of `localhost`/all interfaces; requests with a foreign Host/Origin are rejected.

  `@devicesdk/cli` no longer depends on `workerd` or ships the legacy simulator files; a clean CLI-only install drops from ~593 MB to ~476 MB on this repo (the platform binary is no longer downloaded). The remaining `workerd` entries in the monorepo lockfile come only from the optional `wrangler` devDependency used to deploy the docs/website.

- 0d0152a: Device-bound firmware tokens. A device no longer carries an account-wide credential: every firmware download (and the new admin `POST /v1/projects/:project/devices/:device/token`) mints a token bound to that `(project, device)` with a dedicated `device` scope. It authenticates only that device's WebSocket; any other route, another device or another project returns `403 device_token_scope`, and it can never download firmware, rotate tokens, use MCP or approve CLI/OAuth credentials. Rotation and revocation (`POST`/`DELETE .../token`) revoke the previous token and close the live WebSocket immediately; the socket re-checks its token id on open, so a rotation racing the handshake cannot leave a revoked socket connected. Rotation runs in one SQLite transaction (never zero or two valid tokens), and device tokens never expire - rotation/revocation is the lifecycle. A failed firmware download (unpublished image or patch failure) leaves the current token valid because the image is built before the credential is swapped. Deleting the device/project/account also revokes. The `device` scope is never grantable to API tokens or OAuth clients. Breaking: the migration deletes pre-existing account-wide firmware tokens, so firmware flashed before this change must be reflashed (or have its token rotated) to reconnect.
- 05de74c: Clarify that the Home Assistant integration is not available yet: there is no
  HACS package or add-on to install, so the guide and recipe now mark the setup
  as planned instead of presenting it as installable.
- 756bba5: Clean up the shared engine surface: one `assertRpcCallDepth` helper for the
  server/harness/CLI bridges, test adapters moved to
  `@devicesdk/core/engine/testing`, unused exports removed from the engine index,
  and the duplicated server KV limits deleted. Documentation for the engine,
  ports, internal seams and the `stripInternal` decision is in
  `packages/core/docs/engine.md`.

  Breaking internal surface: the public `@devicesdk/core/engine` index no longer re-exports `MemoryKv`, `MemoryStorage`, `MemorySink`, `FakeClock`, `createEngine`, `createWorker`, `makeDevicesProxy`, `currentRpcDepth`, `runWithRpcDepth`, `BLOCKED_METHODS` or `asLogSink`. Test adapters moved to `@devicesdk/core/engine/testing`; the other helpers remain available from their source modules to in-repo adapters. User scripts are unaffected (they import from `@devicesdk/core` / `@devicesdk/core/harness`).

- d4636bb: Document the capabilities handshake (`protocol`/`capabilities`/`limits`), the
  device status fields it populates, and the `command_not_supported` error that
  replaces firmware-version gating and the 5 second command timeout.
- da29404: Document that `devicesdk test` and MCP `devicesdk_simulate` run on the shared device engine (same command, cron, KV, console and RPC semantics as the server). Add a CLI isolated-runner test that exercises engine command validation, fire-and-forget commands, `persistLog` and `emitState`.
- 8c4fcd9: Add backup and offline restore for the self-hosted server (plans/016 F6.1).
  - **Archive format** (`@devicesdk/core/backup`): a single `tar.gz` with a versioned
    `manifest.json` (format version, schema/migration point, timestamp, row counts,
    per-file size and SHA-256, plus a checksum over the entry list). Optional
    AES-256-GCM encryption with a scrypt-derived key. The reader is a strict
    ustar subset: absolute paths, `..`, backslashes, NUL bytes, symlinks,
    hardlinks and device/fifo entries are rejected, so an archive can never
    write outside its staging directory.
  - **`POST /v1/admin/backup`** (admin scope, rate limited, one at a time)
    snapshots SQLite with `VACUUM INTO`, collects every deployed script and the
    token HMAC secret (`.api-token-secret`, so restored tokens, sessions and
    device credentials keep working) plus the future OTA/TLS secrets, and writes
    a `0600` archive under `DATA_DIR/backups/`. The firmware cache is excluded.
    `GET /v1/admin/backups` lists archives and `GET /v1/admin/backups/:id`
    streams one. Retention is `BACKUP_KEEP` (default 10, `0` keeps all).
  - **Offline restore** (`bun run restore -- <archive>` in `apps/server`):
    refuses to run while a server owns `DATA_DIR`, refuses archives from a newer
    server, verifies every byte into a staging directory, runs
    `PRAGMA integrity_check`, takes an automatic pre-restore backup, swaps files
    with renames (rolling back on failure) and forward-migrates an older
    database. `--force` is required to overwrite existing state; `--dry-run`
    verifies without writing. There is deliberately no REST/MCP restore.
    The server writes `DATA_DIR/server.pid` and refuses to boot while a restore
    lock is held.
  - **CLI**: `devicesdk backup create|list|download|verify` with the standard
    `--json` envelope; downloads stream and are checked against the server's
    SHA-256. **MCP**: `devicesdk_backup_create` (admin, `confirm`/`dry_run`) and
    `devicesdk_backup_list` (admin); the archive stays on the server and no tool
    accepts a passphrase.
  - Review hardening: the archive is only considered valid after the gzip stream is drained
    to EOF (the GCM tag and CRC are verified even when the tar ends earlier), the container
    header is authenticated as AAD, scrypt is asynchronous and rejects hostile parameters,
    `verifyBackupArchive` always closes its streams, and manifest size/file limits are
    enforced. Restore takes the lock atomically before checking the server pid (the server
    mirrors the re-check), journals the swap and rolls back an interrupted restore, protects
    pre-restore snapshots from `BACKUP_KEEP`, moves the old `-wal`/`-shm` into the undo copy,
    reads counts/schema from the snapshot itself, copies+hashes scripts in one pass (recording
    `missing_files`), and `--dry-run` no longer writes to `DATA_DIR`.
  - Verification round: closing a large archive mid-stream can no longer hang (the
    decompression pump wakes on destroy and `close()` has a hard time bound; regression tests
    cover `readBackupManifest`, aborted verification and double close on 3 MiB archives);
    a recycled pid or orphan lock is detected by comparing the process starttime recorded in
    the pid/lock file (never by cmdline, so a compiled server is still recognised), and the boot/restore
    errors spell out how to recover; `bun run restore -- --recover` rolls back an interrupted
    restore (metadata and WAL/SHM included) and the boot message names it; pre-restore
    snapshots get their own `BACKUP_KEEP_PRE_RESTORE` budget; scrypt is capped at 128 MiB and
    hostile parameters are rejected before allocating. Note: the container header is now
    authenticated as AAD, so encrypted archives written by earlier builds of this branch do
    not open - there is no migration; take a new backup.
  - Docs: a rewritten self-hosting backup/restore section (schema guard,
    staging, pre-restore snapshot, scheduling with a systemd user timer, off-site
    copies and file security) and a `devicesdk backup` CLI reference.

- 3b0ca1c: Per-flash-size ESP32 layouts: OTA only on 8 MB boards.
  - Firmware: `partitions-4mb-factory.csv` (unchanged factory layout, no OTA) and
    `partitions-8mb-ota.csv` (ota_0/ota_1/otadata/nvs/coredump), selected by
    `sdkconfig.defaults.4mb|8mb`; bootloader rollback and coredump only on 8 MB,
    with explicit anti-rollback/secure-boot/flash-encryption guards and WDT panic.
    The `device_connected` handshake now carries optional `flash_size` and the
    derived `ota` capability (`esp_ota_get_next_update_partition() != NULL`).
  - CI builds the matrix esp32-4mb, esp32c3-4mb, esp32c61-8mb, publishes
    `<target>-<size>-client.bin`, `<target>-8mb-app.bin`, per-asset sidecars and
    `SHA256SUMS`, enforces the 90% slot gate and counts release assets from the
    matrix (asset names change: breaking, same PR).
  - Server: `firmwareSync` fetches the sized assets (404s tolerated for legacy
    releases); `downloadFirmware` accepts `flash_size`, serves the matching image
    with the legacy name as a fallback cache, and recalculates the ESP checksum at
    the layout's app offset (0x10000 factory, 0x20000 OTA).
  - CLI: `devicesdk flash --flash-size 4|8`, defaulting per target (8 for the
    C61, 4 otherwise); a C61 flashed with the old 4 MB default is now rejected by
    the server with `FLASH_SIZE_NOT_SUPPORTED`, so use `--flash-size 8`.
  - Flashing is guarded by `firmware/esp32/scripts/flash.sh` (repo-local, no
    private paths): merged/app/reset-otadata/ota-state with sidecar (`kind`
    merged|app, slot size), flash-id and partition-table checks; app-only
    preserves NVS and the OTA floor and writes the versioned 8 KB
    `ota_data_initial.bin` separately. `scripts/build-variants.sh` is the single
    build path for CI and local builds (per-variant sdkconfig guard included).

- 70aa974: Trust store, `cfg_hash` seeding and monotonic `build_seq` (P1b of plans/017).
  - Firmware: the ESP32 image now carries a fixed `TRUST_BLOCK` placeholder with
    an invalid CRC, so booting an unpatched release/OTA image never overwrites
    NVS. The server patches it on USB download to a neutral inactive record
    (zero keys/CAs) with a valid CRC. The firmware loads the trust state from two
    CRC-protected NVS blobs (`trust_a`/`trust_b`), writes rotations into the slot
    with the lower `trust_seq` and commits before returning; a power cut leaves
    one valid copy. Seeding from the patched block is gated by a SHA-256 config
    hash and never lowers `trust_seq`; failed hash writes are capped at three
    boots and an identical store is not rewritten.
  - 4 MB boards use a reduced trust-store profile (1 OTA key, 2 CAs <=1 KB) to
    fit the six NVS pages: the page/chunk model peaks at 3/6 pages including the
    GC reserve, while the full 2-key/3-CA store needs 5/6 and leaves no margin
    for chunk fragmentation. 8 MB boards keep the full profile. Boot uses
    heap-allocated decode buffers and frees them before Wi-Fi; only the active
    store stays resident (19,280 B less .bss on every target).
  - `firmware/BUILD_SEQ` is appended to the firmware version as
    `MAJOR.MINOR.PATCH+SSSSSSSSSS` (e.g. `0.3.3+0000000042`); pre-release
    versions such as `0.3.3-rc.1` keep their package version without a build_seq
    suffix. The firmware reads it from `esp_app_get_description()` and CI rejects
    a value that did not advance past the last `firmware-esp32@v*` tag. The gate
    is two-mode: an untagged package version must advance; a re-run for a version
    whose tag already exists must match the BUILD_SEQ stored in that tag, so
    completing a partial release is not blocked. The NVS build floor and
    anti-downgrade policy are implemented and host-tested; they only advance on
    an OTA commit in P3.
  - The download patcher refuses to rewrite a TRUST_BLOCK unless there is
    exactly one candidate and it is pristine (zero tail/CRC) or already the
    neutral record with a valid CRC; unrelated `TRST` byte sequences are an
    error, never an overwrite.
  - Handshake: optional `build_seq`, `trust_seq`, `ota_key_ids[]` and `ca_ids[]`.
    The server parses each field in isolation (like `flash_size`/telemetry),
    exposes them in device status/diagnostics, and never rejects a handshake for
    a malformed or hostile value. Older firmware and older servers remain
    compatible.
  - Tests/docs: host tests for CRC, A/B selection, equal/truncated sequences,
    the version parser, the anti-downgrade policy and fingerprint ids; NVS budget
    script; firmware and architecture notes.

- 277de7a: Document the onboard WS2812 LED of the ESP32-C61-DevKitC-1 as GPIO 8 (was
  GPIO 5) and replace the unsupported `pioWs2812*` examples on the ESP32-C61 and
  ESP32-C3 pages with the portable `OnboardLED` (virtual pin 99) on/off API that
  the ESP32 firmware actually implements.
- 6b8926a: Infra cleanup: keep the `./data` bind mount and document the uid 1000
  ownership, document that `SECURE_COOKIES` must be true behind TLS, make the
  server build cache the docs index and invalidate on docs changes, gate the
  docker workflow on the squash-merged release commit with concurrency on the
  build job, and remove the orphaned `apps/api/openapi.json` (the website consumes
  `apps/server/openapi.json`).
- 84a12d3: Align the generated project AGENTS.md and the agent-facing docs with the real
  24-tool MCP catalog: per-tool scopes, `confirm`/`dry_run`, diagnostics, prompts
  and `devicesdk://` resources, the structured error envelope, and the OpenCode V2
  `mcp.servers` shape. A CLI test now fails if the generated AGENTS.md cites a tool
  that does not exist in the server catalog.
- 7402253: OAuth and MCP discovery now require HTTPS (or loopback). The authorization server spec requires TLS, so on plain HTTP to a non-loopback host `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` (and `/mcp` form), `/oauth/register`, `/oauth/authorize` and `/oauth/token` return an actionable `403 oauth_requires_https` instead of pretending to work; `https:`, a trusted proxy (`TRUST_PROXY=true` with the first `X-Forwarded-Proto` value `https`) and a real loopback socket peer (`localhost`/`127.0.0.0/8`/`::1`, also requiring a loopback first `X-Forwarded-For` when present) are accepted; the `Host` header is never trusted. With `TRUST_PROXY`, a proxy that reports `X-Forwarded-Proto: http` keeps OAuth disabled even if it connects over loopback. A `401` from `/mcp` over plain HTTP now advertises only `Bearer`, without the OAuth `resource_metadata` pointer, so MCP clients fall back to the documented static-token path. There is deliberately no override to force OAuth over insecure HTTP. `devicesdk init` now generates `.mcp.json` with an `Authorization: Bearer ${DEVICESDK_API_TOKEN}` header placeholder for HTTP non-loopback hosts (and keeps the plain OAuth-capable URL for HTTPS and loopback). Docs cover both options, including the reverse-proxy `TRUST_PROXY`/`SECURE_COOKIES` setup. Breaking: MCP clients that relied on OAuth discovery over plain HTTP must switch to a scoped API token or HTTPS.
- baa4741: Post-review fixes for the harness, `devicesdk test` and the typecheck gate.
  - Device command arguments are validated by one shared module
    (`@devicesdk/core`) used by both the production sender and the fake harness
    device: pins 0..99 (sensors 0..28), I2C bus/address/bytes, PWM duty/frequency,
    WS2812 pixels, UART/SPI settings, ROM/model. A script that passes
    `devicesdk test` can no longer fail only on real hardware; a parity test runs
    the same valid/invalid cases through both.
  - `devicesdk test` now runs every device (and its scenario module) in a separate
    child process with a hard timeout (`--timeout`, default 20 s), process-group
    kill and explicit `process.exit` after reporting. A synchronous infinite loop
    no longer hangs the CLI/CI.
  - `console.*` serialization is shared with the server (`JSON.stringify(args)`),
    so harness logs match production.
  - Harness handler errors are recorded in `h.errors` and do not abort other
    crons or the connection; concurrent `message()` calls are serialized FIFO;
    command timeouts use the server's message and default below the step timeout;
    scenarios can set `commandTimeoutMs`.
  - `build`/`deploy` generate `devicesdk-env.d.ts` before typechecking (and the
    generated tsconfig includes it); tsconfig option errors are reported as
    diagnostics.
  - Added regression tests for typecheck failure before upload, init scaffolding
    (scenario, scripts, TypeScript), `test --json` exit code 7, cron-parser
    parity with the server, the shared log format and KV seed limits.

- e9d71b2: Token scopes. Every credential now carries an explicit scope set (`read`, `write`, `hardware`, `admin`; admin implies the rest) and every `/v1` route declares the one scope it needs in a single central table. GET/HEAD need `read`; project/device/env/script mutations and deploys need `write` (scripts run on your devices, so `write` is code execution); device commands and firmware downloads need `hardware`; deletes, token management and password changes need `admin`. Missing scopes return an actionable `403 insufficient_scope` (`required`, `granted`, `hint`) plus a `WWW-Authenticate` header. The credential-minting pages `/cli/auth` and `/oauth/authorize` now accept only a dashboard session: API, OAuth, CLI and firmware Bearer tokens get `403 session_required`, closing a read/hardware-to-admin escalation path. Dashboard sessions and CLI tokens are admin; API tokens take a `scopes` list (default read+write); OAuth clients request scopes shown and individually grantable on the consent screen (default read+write, never admin, hardware only if requested and explicitly ticked); device firmware tokens are `hardware` only (valid account-wide until F1.2 binds them to a device). MCP tools declare their required scope in the description, each tool's REST route is test-verified against that declaration, and `devicesdk_docs_search` enforces `read` locally; denied calls surface the same 403 body as an actionable tool error. The migration invalidates every pre-existing API, CLI and OAuth token (no legacy path): recreate API tokens, run `devicesdk login` again and reconnect OAuth clients. Old values return `401 invalid_token`; a row with no recorded scope returns `401 token_scope_missing` instead of defaulting to admin.

## 0.2.2

### Patch Changes

- b8ae3ea: Fix the changelog's firmware distribution description: firmware ships as versioned GitHub Releases that the server fetches at boot, not bundled into the Docker image.

## 0.2.1

### Patch Changes

- eefbd27: Document the firmware version handshake: devices report their firmware version and device type, visible in `devicesdk status`, the dashboard, and the API; firmware predating version reporting shows as unknown, and the DHT/1-Wire commands fail fast with a reflash error when the device firmware is known to be too old.

## 0.2.0

### Minor Changes

- 4a39013: Add `NextionDisplay`, a device-script driver for ITEAD Nextion serial HMI displays.

  Import it from the new `@devicesdk/core/nextion` subpath:

  ```ts
  import { NextionDisplay } from "@devicesdk/core/nextion";

  const display = new NextionDisplay(this.env.DEVICE, {
    port: 2,
    txPin: 17,
    rxPin: 16,
    baudRate: 115200,
  });
  await display.connect();
  await display.setPage(0);
  await display.setText("tTitle", "Hello");
  await display.setNumber("nTemp", 215);
  ```

  The driver handles the Nextion wire protocol (ASCII instructions terminated
  by `0xFF 0xFF 0xFF`) over the existing `DEVICE.uart*` API: `setPage`,
  `setText` (quotes/control chars stripped, `\\` and `\r` escapes encoded),
  `setNumber`, `setVisible`, color setters, `refresh`, `get(component,
attribute?)` and `getNumber`. `get` reads in short chunks until the frame
  terminator and **throws** on no reply, truncation, or panel error bytes -
  it never returns an empty or truncated value silently - plus
  `toBytes`/`bytesToAscii` helpers for raw reads. Touch events are **not yet
  supported** - the reactive touch path needs an event-driven UART receive push
  on the firmware and is planned as Phase 2 (see
  `docs/designs/nextion-dev-experience.md`).

  The `devicesdk dev` simulator gains a **UART injector panel**: per-port
  receive buffers, hex-byte input with Nextion touch/get presets, and
  hex+ASCII rendering of `uart_write`/`uart_read` in the event log, so
  request/response exchanges can be exercised without hardware.

  New docs: the [Using Nextion Displays](https://docs.devicesdk.com/guides/using-nextion/)
  guide and a runnable `examples/nextion-dashboard` project.

- 3a687f9: Add DS18B20 (1-Wire) and DHT11/DHT22 sensor support end to end.

  Three new device commands are available from device scripts:
  - `DEVICE.onewireSearch(pin)` - walks the 1-Wire bus and returns one ROM code per DS18B20, so several probes can share a single GPIO.
  - `DEVICE.onewireReadTemperature(pin, rom?)` - reads one addressed probe, or the only probe on the bus when `rom` is omitted (Skip ROM).
  - `DEVICE.dhtRead(pin, "dht11" | "dht22")` - returns temperature and humidity in one command.

  Both firmwares implement the protocols natively: the Pico bit-bangs 1-Wire and DHT on core 1, and the ESP32 drives 1-Wire through `espressif/onewire_bus` (RMT backend, or the UART backend on the ESP32-C61 which has no RMT) with DHT bit-banged in short per-bit critical sections. Scratchpad CRC and DHT checksum failures surface as command errors instead of bogus readings, and DHT reads are rate-limited to one every 2 seconds per pin in firmware.

  The `devicesdk dev` simulator answers all three commands with plausible canned data, and the new `/recipes/ds18b20-probe/` page documents wiring (including the required 4.7 kOhm pull-up) and usage.

## 0.1.1

### Patch Changes

- 99ed8dc: Remove the legacy `docs/public/` directory and the `apps/website` `/docs/` mount. Documentation now lives exclusively in `apps/docs` and is served from `https://docs.devicesdk.com`. The marketing site redirects all `/docs/*` URLs to the new subdomain with the path preserved, and the API reference stays on the main site at `/api/`. The server docs FTS index, README, and hardcoded docs links across the codebase are updated to point to the new docs location.

## 0.1.0

### Minor Changes

- 005a049: Add a new Nimbus-based documentation app (`apps/docs`) and deploy it to `docs.devicesdk.com` as a Cloudflare Workers static site. All existing documentation pages from `docs/public` are copied into `apps/docs/src/content/docs` with rewritten internal links (dropping the `/docs/` prefix) and mapped to the existing sidebar order. The existing website at `devicesdk.com/docs` is left untouched for this initial phase.
