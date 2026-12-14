# @devicesdk/server

## 0.6.0

### Minor Changes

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

- cd4f14d: Run the server device runtime on the shared engine: DeviceSession keeps the WebSocket handshake, watchers, SQLite persistence, state/last_error/usage and crash isolation; script loading, FIFO dispatch, crons, RPC depth and command semantics come from `@devicesdk/core/engine`.

  Inter-device RPC now enforces `MAX_CALL_DEPTH=3` for real: a cycle (A -> B -> A) or a chain deeper than 3 hops fails with "Inter-device RPC call depth limit (3) exceeded" instead of recursing indefinitely. This is a behaviour change for scripts that relied on the old unbounded path.

  The private `@devicesdk/device-engine` wrapper is removed; the server imports `@devicesdk/core/engine` directly. Server-adapter seams on the engine (`gateCommand`, `isConnectionAlive`, `setCapabilities`, `sendCommandAndWaitRaw`, `rejectPendingCommands`, sink `error`) are marked `@internal` and are not part of the user-facing script API.

  A device script whose `onDeviceConnect` never resolves no longer hangs the server: handshakes and engine-ready waits are bounded at 5 seconds. REST/MCP commands and the deploy reboot then use the direct socket path while the handler is still pending; lifecycle hooks for that device remain queued in its FIFO until the handler settles.

  While a `onDeviceConnect` is pending, crons stay unarmed until a new deploy or reconnect completes the connect; a second handshake is collapsed while a connect is already in flight.

- 0d0152a: Device-bound firmware tokens. A device no longer carries an account-wide credential: every firmware download (and the new admin `POST /v1/projects/:project/devices/:device/token`) mints a token bound to that `(project, device)` with a dedicated `device` scope. It authenticates only that device's WebSocket; any other route, another device or another project returns `403 device_token_scope`, and it can never download firmware, rotate tokens, use MCP or approve CLI/OAuth credentials. Rotation and revocation (`POST`/`DELETE .../token`) revoke the previous token and close the live WebSocket immediately; the socket re-checks its token id on open, so a rotation racing the handshake cannot leave a revoked socket connected. Rotation runs in one SQLite transaction (never zero or two valid tokens), and device tokens never expire - rotation/revocation is the lifecycle. A failed firmware download (unpublished image or patch failure) leaves the current token valid because the image is built before the credential is swapped. Deleting the device/project/account also revokes. The `device` scope is never grantable to API tokens or OAuth clients. Breaking: the migration deletes pre-existing account-wide firmware tokens, so firmware flashed before this change must be reflashed (or have its token rotated) to reconnect.
- ee89c56: Make the built-in docs search section-aware and add `devicesdk_docs_read`.
  - The FTS5 index is now chunked by h2/h3 section (`path`, `title`, `heading`,
    `anchor`, `level`, section markdown) instead of one row per page, with
    github-slugger anchors that match the live Astro site. Page intros are
    indexed too (heading = page title, empty anchor) so definitions in the
    opening paragraphs are searchable. Identifier forms (`device_id`,
    `set_gpio_state`, `setGpioState`, "set gpio state") are indexed together,
    "Related"/"See also" link lists are kept out of results, and bm25 weights
    title 10 / heading 5 / content 1.
  - `devicesdk_docs_search` returns deduplicated sections with path, anchor, URL,
    heading, snippet and score; `limit` is configurable (1-20, default 8) and
    `offset` paginates. Queries are capped at 256 characters / 16 terms and
    `offset` at 10,000 so a huge MATCH cannot block the event loop; oversized or
    unparseable queries return `query_too_long` / `invalid_query` instead of
    being reported (and logged) as "no results".
  - New `devicesdk_docs_read(path, anchor?)` returns the original section or page
    markdown (capped at 32,000 characters) with actionable `not_found` /
    `anchor_not_found` errors and suggestions.
  - New MCP resources `devicesdk://docs/index` and `devicesdk://docs/{path}`;
    listing resources without the `read` scope returns an empty page list rather
    than failing the whole `resources/list`.
  - Zero-result queries are counted and logged (normalised, truncated to 80
    chars) as `docs_search_zero_results`, rate-limited per query and globally
    (30 lines per 5 minutes). The normalised query text is written in clear, so
    callers must not paste secrets into queries.

- 5b308b8: Persist entity state (plans/014): `DEVICE.emitState(entityId, value)` now stores
  a last-known value per entity plus a bounded history (7 days / 10k rows per
  device, 1 s coalescing, repeated-value dedupe with a 5 minute heartbeat, 4 KB
  value cap, 50 writes/s budget, 256 persisted entities per device - beyond the
  cap live watchers still receive the value but it is not stored) in
  `device_entity_states` and
  `device_entity_state_latest`. Attached watchers receive the last-known values as
  `state` frames with `replay: true`; new REST routes `GET .../state` and
  `GET .../state/:entity` (since/until/limit/cursor/downsample, `read` scope) and a
  `devicesdk_device_state` MCP tool expose them. Deleting a device/project/account
  removes the rows; the janitor prunes history by retention. New
  `devicesdk state [device] [entity]` CLI command (latest values, history, live
  tail, `--json`).
- d4636bb: Devices now negotiate capabilities in the connection handshake. The first frame
  (`device_connected`) must announce `protocol`, `firmware_version`,
  `device_type`, `capabilities` (the command types the firmware implements) and
  `limits`; the server persists that matrix, exposes it through the device status
  API and watcher events, and fails commands the firmware did not announce with a
  `command_not_supported` error before they hit the 5 second timeout. Firmware
  without the handshake is rejected on connect with close code 4400 and a
  "firmware too old: reflash" log line; legacy compatibility is intentionally
  dropped, so reflash ESP32/Pico devices once.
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

- 7402253: OAuth and MCP discovery now require HTTPS (or loopback). The authorization server spec requires TLS, so on plain HTTP to a non-loopback host `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` (and `/mcp` form), `/oauth/register`, `/oauth/authorize` and `/oauth/token` return an actionable `403 oauth_requires_https` instead of pretending to work; `https:`, a trusted proxy (`TRUST_PROXY=true` with the first `X-Forwarded-Proto` value `https`) and a real loopback socket peer (`localhost`/`127.0.0.0/8`/`::1`, also requiring a loopback first `X-Forwarded-For` when present) are accepted; the `Host` header is never trusted. With `TRUST_PROXY`, a proxy that reports `X-Forwarded-Proto: http` keeps OAuth disabled even if it connects over loopback. A `401` from `/mcp` over plain HTTP now advertises only `Bearer`, without the OAuth `resource_metadata` pointer, so MCP clients fall back to the documented static-token path. There is deliberately no override to force OAuth over insecure HTTP. `devicesdk init` now generates `.mcp.json` with an `Authorization: Bearer ${DEVICESDK_API_TOKEN}` header placeholder for HTTP non-loopback hosts (and keeps the plain OAuth-capable URL for HTTPS and loopback). Docs cover both options, including the reverse-proxy `TRUST_PROXY`/`SECURE_COOKIES` setup. Breaking: MCP clients that relied on OAuth discovery over plain HTTP must switch to a scoped API token or HTTPS.
- f61a788: Make script errors observable: failures in the bundle import, onDeviceConnect,
  onMessage, onCron and inter-device RPC are persisted to `device_logs` (message
  plus up to five path-free stack frames, rate limited to 10 lines per second per
  device with a suppression summary) and the last one is stored on the device as
  `last_error` (`{message, kind, at}`). `GET /v1/.../devices/:deviceId/status`,
  the watcher `status` event, MCP `devicesdk_device_status` / `devicesdk_diagnostics`
  and `devicesdk status` (human and `--json`) now expose it.
- 554c74f: Expose handshake telemetry in the device status API. Firmware may now include
  `largest_free_block_bytes` next to `uptime_ms`, `free_heap_bytes`, `rssi_dbm`
  and `reset_reason`, and `GET /v1/projects/:p/devices/:d/status` returns the
  last handshake's `telemetry` object (live only, `null` until the device
  reconnects; malformed telemetry is still dropped without rejecting the
  handshake).
- 96b17df: Accept the optional `telemetry` object from the `device_connected` handshake
  (uptime, free heap, RSSI, reset reason) and keep it in the parsed capability
  matrix for diagnostics. Unknown fields are ignored, malformed telemetry is
  dropped without rejecting the handshake, and handshakes without telemetry keep
  working unchanged. The device status API does not expose it yet.
- e9d71b2: Token scopes. Every credential now carries an explicit scope set (`read`, `write`, `hardware`, `admin`; admin implies the rest) and every `/v1` route declares the one scope it needs in a single central table. GET/HEAD need `read`; project/device/env/script mutations and deploys need `write` (scripts run on your devices, so `write` is code execution); device commands and firmware downloads need `hardware`; deletes, token management and password changes need `admin`. Missing scopes return an actionable `403 insufficient_scope` (`required`, `granted`, `hint`) plus a `WWW-Authenticate` header. The credential-minting pages `/cli/auth` and `/oauth/authorize` now accept only a dashboard session: API, OAuth, CLI and firmware Bearer tokens get `403 session_required`, closing a read/hardware-to-admin escalation path. Dashboard sessions and CLI tokens are admin; API tokens take a `scopes` list (default read+write); OAuth clients request scopes shown and individually grantable on the consent screen (default read+write, never admin, hardware only if requested and explicitly ticked); device firmware tokens are `hardware` only (valid account-wide until F1.2 binds them to a device). MCP tools declare their required scope in the description, each tool's REST route is test-verified against that declaration, and `devicesdk_docs_search` enforces `read` locally; denied calls surface the same 403 body as an actionable tool error. The migration invalidates every pre-existing API, CLI and OAuth token (no legacy path): recreate API tokens, run `devicesdk login` again and reconnect OAuth clients. Old values return `401 invalid_token`; a row with no recorded scope returns `401 token_scope_missing` instead of defaulting to admin.

### Patch Changes

- 8786123: Harden the CLI device-code token endpoints:
  - Request bodies for `poll`, `refresh` and `revoke` are validated with Zod
    (bounded string lengths) and rejected with a consistent `Invalid request body.`
    instead of ad-hoc missing-field checks.
  - The advertised `expires_in` stays at 24 hours, now documented as the refresh
    interval (the CLI refreshes in the last 5 minutes of that window); the row's
    real TTL remains 30 days (`CLI_TOKEN_TTL_SECONDS`, matching
    `cli_tokens.expires_at`). Both values are now explicit and tested.
  - The user code is generated with `randomInt` instead of modulo on random bytes,
    removing the bias toward the start of the alphabet (format unchanged).
  - `revoke` reports `revoked: false` when no matching token was deleted instead
    of always claiming success.

  `devicesdk logout` now sends the refresh token in the revoke body, so it works
  against servers that require it.

- f1dcfaf: Store session tokens as HMAC-SHA256 hashes instead of plaintext. Session lookup and logout hash the presented cookie value, so a database dump no longer yields replayable sessions. Migration 0032 deletes existing sessions (one-time re-login) because SQLite cannot re-hash them in place. The dashboard e2e seed mirrors the hash for its fixture session.
- 1735b02: Harden the MCP in-process loopback: tool path parameters are validated against the slug/env-key charsets and every path segment is encoded individually, with a normalization check that refuses dot segments. Values outside the allowed charsets are rejected before any request is routed.
- e7eb9c7: OAuth hardening: authorization codes are consumed atomically after every validation passes, so concurrent exchanges yield exactly one token and a failed attempt does not burn the code. Dynamic client registration now allowlists redirect URIs (https any host, http on loopback/private-LAN/.local, native-app schemes) and rejects scriptable and non-navigational schemes plus userinfo, with bounded list count and URI length; the same policy is re-checked at authorization time. The consent page shows the client id and the redirect destination. The CLI approval page only renders after the verification code is typed and submitted, and the login prompt now asks the user to enter that code in the browser.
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

- 14e8922: Isolate user-script crashes: an uncaught error raised from a script's async context (for example a timer callback) is written to the device log as an error and no longer terminates the server process. Unattributable exceptions still exit to avoid running on corrupted state. Script errors are rate limited per device (10/s plus a suppression summary) so a broken interval cannot flood the log, and server-internal timers created during a dispatch run outside the script log context.
- 7b489c8: Delete `device_kv`, `device_logs`, `device_usage` rows and managed firmware tokens when a device, project or user is deleted. The database deletes run in the same transaction as the parent row, and the in-memory device session is destroyed (sockets closed, timers cleared, pending commands rejected) so a deleted device cannot keep logging or writing KV/usage; late writes from an in-flight handler are suppressed. Account purge also removes pending CLI and OAuth authorization codes, and deletes script blobs after the database commit.
- e090486: Runtime fixes: a cron fire queued behind a busy handler is skipped when the device goes offline instead of firing later, `connected_seconds` accrues periodically while a device stays connected (surviving a crash and spreading across metric buckets), and the per-device KV enforces documented limits: keys up to 128 characters and JSON-serialized values up to 64 KB.
- bcffe04: Assorted server and docs fixes: FTS search tokenizes Unicode terms (including combining marks), metrics series align to storage buckets and exclude usage from deleted devices (default window 1h), the log writer survives DB errors, PORT validation rejects invalid values and treats an empty PORT as the default, install paths use `fileURLToPath`, mDNS announcement failures are logged, firmware checksum bounds are validated, device command error bodies are capped, and the dead `onAlarm` surface is removed.
- 6727213: Harden server storage: write blobs atomically (temp file + rename) and hide/prune orphaned `*.tmp` files, make the blob-list cursor a continuation key instead of an offset so paginated deletes do not skip keys, isolate per-device failures in batch script uploads (reject an empty batch; a total failure is a non-2xx `success:false` response and per-device errors are generic instead of raw internals), key managed firmware tokens by project/device UUID and delete them with the device/project, run script pruning after the new blob is stored, apply migrations in one transaction with `busy_timeout`, and add indexes for log-retention and usage-bucket scans. Managed firmware tokens created by older releases (description keyed by device slug instead of `<project UUID>:<device UUID>`) are not swept automatically; revoke them manually if that firmware is no longer in use.
- 0faf649: OAuth client hygiene, missing indexes and CLI-token write throttling:
  - Migration `0034` adds `oauth_clients.last_used_at` (a timestamp, not a counter),
    backfilled from `created_at`; the janitor now drops only clients unused for
    180 days instead of every registration older than the window, and a successful
    token exchange stamps the client.
  - The OAuth token endpoint validates PKCE `code_verifier` length (43..128,
    RFC 7636) before the hash comparison.
  - Adds the remaining hot-path indexes (`tokens.token_hash`, `tokens.user_id`,
    `tokens.expires_at`, `user_sessions.expires_at`) and drops the unused
    `rate_limits` table (the in-memory limiter is authoritative).
  - `cli_tokens.last_used_at` is written at most once per 5 minutes instead of on
    every authenticated CLI request, and a bearer Authorization header must have
    whitespace after the scheme (`Bearertoken` is no longer accepted).

- Updated dependencies [3fd0f92]
- Updated dependencies [16d48a3]
- Updated dependencies [e95d153]
- Updated dependencies [0743251]
- Updated dependencies [146764d]
- Updated dependencies [cd4f14d]
- Updated dependencies [756bba5]
- Updated dependencies [d4636bb]
- Updated dependencies [b750b10]
- Updated dependencies [8c4fcd9]
- Updated dependencies [3b0ca1c]
- Updated dependencies [70aa974]
- Updated dependencies [9115fbf]
- Updated dependencies [aeeab17]
- Updated dependencies [33a0229]
- Updated dependencies [ed6431d]
- Updated dependencies [277de7a]
- Updated dependencies [c07a5ca]
- Updated dependencies [f7c377d]
- Updated dependencies [baa4741]
- Updated dependencies [554c74f]
  - @devicesdk/core@1.7.0
  - @devicesdk/firmware-esp32@0.4.0
  - @devicesdk/firmware-pico@0.4.0

## 0.5.3

### Patch Changes

- 1723343: Fix firmware version extraction in the CMake build. The regex matched
  whitespace with the POSIX `[[:space:]]` character class, which CMake's regex
  engine does not support, so every binary silently compiled the `0.0.0-dev`
  fallback and devices reported `0.0.0-dev` in the device_connected handshake and
  the server firmware column. Whitespace is now matched with escape sequences
  (`[ \t\r\n]`), an extraction failure is a hard build error, and a
  cmake-only regression check (firmware/scripts/check_version.cmake) fails if the
  real package.json version is no longer extracted.
- Updated dependencies [1723343]
  - @devicesdk/firmware-esp32@0.3.3
  - @devicesdk/firmware-pico@0.3.2

## 0.5.2

### Patch Changes

- 93a0869: Fix a hard crash that bricked single-core ESP32 targets (ESP32-C3/C61): the worker task was created pinned to core 1, but on single-core chips `xTaskCreatePinnedToCore` asserts on any core ID other than 0 (ESP-IDF FreeRTOS, `freertos_tasks_c_additions.h:163`). The task creation runs right after `wifi_init_sta()` on every boot, so a device that failed its first WiFi attempt crashed into a permanent reboot loop before the WiFi backoff retry could fire (observed as a crash immediately after `wifi disconnected, reason=2` + `Failed to connect`). The task is now pinned to `configNUM_CORES - 1` (APP_CPU on dual-core ESP32, core 0 on single-core parts), preserving the DHT bit-bang isolation on dual-core while letting single-core targets boot and retry.
- Updated dependencies [93a0869]
  - @devicesdk/firmware-esp32@0.3.2

## 0.5.1

### Patch Changes

- b8ae3ea: The server now fetches the exact firmware release it was built against at boot instead of relying on firmware binaries baked into the Docker image. `@devicesdk/server` depends on `@devicesdk/firmware-esp32` and `@devicesdk/firmware-pico` (`workspace:*`), so the changeset version bump keeps the pinned firmware in lockstep with the server; at boot the server downloads exactly those release versions into the firmware store (`foundation/firmwareSync.ts`), best-effort, idempotent, and never blocking boot. The Docker image is no longer published until the firmware releases it pins exist (docker.yml waits for them and fails on timeout), so a pulled image never 404s on first boot. A freshly built image therefore always serves the firmware release it shipped with, instead of racing the firmware build and bundling the previous release. Existing deployments keep the firmware version their image pins.

## 0.5.0

### Minor Changes

- eefbd27: Firmware version handshake: the server now parses `firmware_version`/`device_type` from the device `device_connected` payload, persists the last known values, and exposes them in the device GET/status/list endpoints and the watcher status event. Script commands that need newer firmware (`dht_read`, `onewire_search`, `onewire_read_temp`) now fail fast with an actionable reflash error when the device's reported firmware is known to be too old, instead of timing out after 5 seconds. Devices on firmware that does not report a version keep working unchanged.

### Patch Changes

- Updated dependencies [eefbd27]
  - @devicesdk/core@1.6.0

## 0.4.0

### Minor Changes

- 3a687f9: Add DS18B20 (1-Wire) and DHT11/DHT22 sensor support end to end.

  Three new device commands are available from device scripts:
  - `DEVICE.onewireSearch(pin)` - walks the 1-Wire bus and returns one ROM code per DS18B20, so several probes can share a single GPIO.
  - `DEVICE.onewireReadTemperature(pin, rom?)` - reads one addressed probe, or the only probe on the bus when `rom` is omitted (Skip ROM).
  - `DEVICE.dhtRead(pin, "dht11" | "dht22")` - returns temperature and humidity in one command.

  Both firmwares implement the protocols natively: the Pico bit-bangs 1-Wire and DHT on core 1, and the ESP32 drives 1-Wire through `espressif/onewire_bus` (RMT backend, or the UART backend on the ESP32-C61 which has no RMT) with DHT bit-banged in short per-bit critical sections. Scratchpad CRC and DHT checksum failures surface as command errors instead of bogus readings, and DHT reads are rate-limited to one every 2 seconds per pin in firmware.

  The `devicesdk dev` simulator answers all three commands with plausible canned data, and the new `/recipes/ds18b20-probe/` page documents wiring (including the required 4.7 kOhm pull-up) and usage.

### Patch Changes

- Updated dependencies [4a39013]
- Updated dependencies [3a687f9]
  - @devicesdk/core@1.5.0

## 0.3.2

### Patch Changes

- 32b7836: Fix Docker image build failing at the docs-index step: the path passed to
  `build-docs-index.ts` was resolved relative to `apps/server` instead of the
  repo root, so the docs directory was never found.

## 0.3.1

### Patch Changes

- 99ed8dc: Remove the legacy `docs/public/` directory and the `apps/website` `/docs/` mount. Documentation now lives exclusively in `apps/docs` and is served from `https://docs.devicesdk.com`. The marketing site redirects all `/docs/*` URLs to the new subdomain with the path preserved, and the API reference stays on the main site at `/api/`. The server docs FTS index, README, and hardcoded docs links across the codebase are updated to point to the new docs location.
- Updated dependencies [99ed8dc]
  - @devicesdk/core@1.4.6

## 0.3.0

### Minor Changes

- 47a0a95: Add a stateless Streamable-HTTP MCP server bundled into `@devicesdk/server` at `/mcp` - 15 tools covering projects, devices, env vars, script versions, commands, and offline docs search, authenticated via OAuth 2.1 (PKCE + dynamic client registration) or existing API tokens. Every tool re-enters the REST API in-process so behavior always matches the server's own version.

  This replaces the standalone `@devicesdk/mcp` npm package, which is removed - `devicesdk init` now scaffolds `.mcp.json` pointing at the server's own `/mcp` endpoint instead of `npx @devicesdk/mcp`. The docs site's MCP page is rewritten to match.

  `GET /v1/projects/:projectId/devices/:deviceId/logs` is un-deprecated: it was a permanent 410 in the Cloudflare era to protect a Durable Object rows-read quota that no longer exists on the self-hosted SQLite server, so it now returns a real cursor-paginated page of persisted logs. This is what makes `devicesdk_device_logs` a working MCP tool instead of a stub. The watcher WebSocket (`/watch?backfillLimit=N`) remains the dashboard's live-tailing path and is unchanged.

## 0.2.3

### Patch Changes

- c64cc11: Harden the cron parser: a range or stepped range with bounds outside the
  field's valid limits (e.g. `1-999999999 * * * *`) now throws immediately
  instead of expanding into a multi-million-entry set, which could stall the
  server event loop.
- 20987e9: Fix the dashboard failing to load when served by the server: the CORS
  middleware (mounted on every route) reconstructed static-asset responses and
  dropped the implicit Content-Type that `Bun.file` derives from the extension,
  so `/assets/*.css` and `*.js` were served with an empty Content-Type. Combined
  with `nosniff`, browsers refused the stylesheet and module scripts. `serveSpa`
  now sets the Content-Type explicitly.

## 0.2.2

### Patch Changes

- 79dcc96: Update all GitHub repo and Docker image references from `device-sdk/devicesdk-monorepo` to `device-sdk/devicesdk` following the GitHub repository rename.
- Updated dependencies [79dcc96]
  - @devicesdk/core@1.4.5

## 0.2.1

### Patch Changes

- e299282: Baseline community, security, and licensing cleanup:
  - Added `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `SECURITY.md`.
  - Fixed root `README.md` tech-stack copy (website is Vue 3 + Vite SSG, not Hugo).
  - Replaced remaining `CLAUDE.md` references with `AGENTS.md` across docs and firmware readmes.
  - Updated `firmware/pico/IMPLEMENTATIONS.md` and `src/ca_cert.h` comments for the self-hosted era.
  - Added the AGPL-3.0-only license to every workspace `package.json` and copied `LICENSE` into `packages/core`, `packages/cli`, `packages/mcp`, and `packages/typescript-config`.
  - Excluded `examples/*` from the root `pnpm build` to avoid CLI-dependent example builds in the default task.
  - Removed `apps/server/openapi.json` from git, gitignored the generated file, and updated website-deploy triggers to rebuild it from server sources.
  - Hardened Docker defaults: `ALLOW_REGISTRATION=false`, `SECURE_COOKIES=true`, non-root runtime user, and a `/health` `HEALTHCHECK`.
  - Added GitHub issue/PR templates and `CODEOWNERS`.
  - Scoped Device WebSocket `versionId` lookup to the device (`device_id` filter).
  - Scoped CLI token revocation to the authenticated user (`user_id` filter).

- 6f5a3e9: Create `CLAUDE.md` as a symlink to `AGENTS.md` so Claude Code automatically loads the project guidance, and update the Agent Configuration section to document the link.
- Updated dependencies [e299282]
  - @devicesdk/core@1.4.4

## 0.2.0

### Minor Changes

- 7cffbef: Audit Batch 02 - Auth & Token Hardening
  - Drops the legacy plaintext `tokens.token` column after clearing any residual values.
  - Replaces unsalted SHA-256 token storage with HMAC-SHA-256 using a server-side secret (`API_TOKEN_SECRET`); legacy SHA-256 hashes remain verifiable during the transition.
  - Persists an auto-generated API token secret under `DATA_DIR` when `API_TOKEN_SECRET` is not provided.
  - Increases CLI access/refresh token entropy from 16 bytes (128 bits) to 32 bytes (256 bits).
  - Purges expired `cli_tokens` rows in the janitor.
  - Updates dashboard E2E seed fixtures to use `token_hash`/`last_four` now that `tokens.token` is removed.

- 60a9f49: Add mDNS service discovery so devices connect to the server without a static IP.
  - **Server**: a zero-dependency multicast-DNS responder (`apps/server/src/foundation/mdns/`,
    over `node:dgram`) advertises the server as `<MDNS_HOSTNAME>.local` (default
    `devicesdk.local`). Two new env vars: `MDNS_HOSTNAME` (rename to run several DeviceSDK
    servers on one LAN) and `MDNS_ENABLED` (default `true`). Started after the janitor and
    stopped on SIGINT/SIGTERM with a TTL-0 goodbye. Covered by the server's first `bun test`
    suite (packet codec + responder).
  - **Firmware**: ESP32 (`CONFIG_LWIP_DNS_SUPPORT_MDNS_QUERIES`) and Pico W (`LWIP_IGMP` +
    `LWIP_DNS_SUPPORT_MDNS_QUERIES`) now resolve `.local` hostnames over mDNS, so a device
    flashed with `--host http://devicesdk.local:8080` keeps reaching the server across DHCP
    lease changes. No connection-logic changes - the existing explicit-port heuristic already
    selects plain `ws://` for LAN hosts.
  - **Docs**: README, quickstart, and the `flash` CLI reference document flashing against the
    mDNS name; the roadmap marks server-side mDNS advertisement as shipped.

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

- f052fed: Add audit findings as addressable batches, plus `/pull` and `/feature` OpenCode commands
  - Added `audit/batch-*.md` files grouping security, code-quality, dependency,
    architecture, and documentation findings from the project-wide audit into
    small batches of 3–4 tasks each.
  - Added `.opencode/commands/pull.md` so `/pull` checks out `main` and pulls the
    latest changes.
  - Added `.opencode/commands/feature.md` and `.opencode/skills/feature/SKILL.md`
    so `/feature <path-or-instruction>` delegates implementation to a subagent,
    auto-reviews and fixes BLOCKER/IMPORTANT findings in a loop, and opens a PR.
  - Updated `AGENTS.md` to list the new `/pull` and `/feature` commands alongside
    the other OpenCode slash commands.

- ab7ea11: Critical safety and correctness fixes (Audit Batch 01).
  - **Database atomicity**: `D1CompatDatabase.batch()` now executes statements inside a synchronous `db.transaction(...)` callback, restoring atomicity for callers that rely on `c.env.DB.batch()` (entity upserts, env-var sets, CLI token refresh).
  - **Health probes**: added unauthenticated `GET /health` and `GET /ready` endpoints. `/health` returns a lightweight `{success:true,result:{status:"ok"}}`; `/ready` verifies SQLite is writable and returns 503 if not. The troubleshooting docs now reference both endpoints.
  - **Device socket replacement**: when a new connection replaces a stale one, the outgoing socket's pending commands are rejected immediately and its `connectedSeconds` usage is recorded before the replacement takes over.
  - **Process crash protection**: `server.ts` now registers `unhandledRejection` (log) and `uncaughtException` (log + `process.exit(1)`) handlers in addition to the existing `SIGTERM`/`SIGINT` shutdown logic.

- 3a72934: Self-host release readiness pass
  - Added `KNOWN_NOT_ISSUES.md` documenting the npm Trusted Publishers release setup.
  - Fixed dashboard token snippet and redirect allow-list for custom self-hosted origins.
  - Added `apps/server/.env.example` and a `TRUST_PROXY` setting so rate limiting safely handles reverse proxies.
  - Removed stale cloud-era wording from `@devicesdk/core`, the CLI `init` template, and `examples/AGENTS.md`.
  - Corrected OTA firmware claims in docs until the feature ships.
  - Updated `TROUBLESHOOT.md` to reference self-hosted dashboard URLs and generic proxy/CDN guidance.
  - Added `data/` directories to `.gitignore`, pinned the Bun version in `Dockerfile` to `1.3.14`, and renamed `durableObjectStub.ts` to `deviceHandle.ts`.
  - Documented the intentionally skipped migration `0003` in `apps/server/migrations/README.md`.

- 1d977f9: Add an end-to-end test suite for the server, taking line coverage to ~96% (and
  function coverage ~89%), well past the 85% bar. A new in-process harness
  (`apps/server/tests/harness.ts`) boots the real Bun server on an ephemeral port
  and drives it over HTTP plus device/watcher WebSockets, with a device simulator
  that speaks the firmware protocol. The suite covers auth + CLI device-code flow,
  projects, devices, entities, scripts (upload/deploy/batch/pruning), tokens,
  env-vars, firmware download + checksum patching, metrics, logs, the db layer,
  cron parsing, and the device runtime (sessions, sender surface, KV, inter-device
  RPC, log/state broadcasts, backfill). CI gains a `Server E2E Tests` job that runs
  the suite with a project-wide ≥85% coverage gate (`scripts/coverage-gate.ts`).
- 4ab9f27: Add a Bun FileSink-backed server logger with size-based rotation and inject it into runtime classes.
  - `ServerLogger` is a global singleton that writes JSON log lines to `DATA_DIR/server.log` (override via `LOG_FILE`).
  - Logs are flushed after each write and rotated when the file exceeds 10 MiB (configurable via constructor options; kept up to 5 backups).
  - `DeviceHub` and `DeviceSession` now receive the logger through constructor injection.
  - Replaced the stray `console.debug` in `getDeviceConnectionStatus` with the new logger.

- Updated dependencies [874cd73]
- Updated dependencies [3a72934]
- Updated dependencies [6d0a71b]
  - @devicesdk/core@1.4.3
