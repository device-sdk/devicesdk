# @devicesdk/core

## 2.1.0

### Minor Changes

- 4334ecc: Alerts by value can be in `devicesdk.ts`: add `alerts` to a device, and `devicesdk deploy` sends them with the script. They belong to the version, so a rollback brings back the earlier ones. Alerts from the dashboard, the API and MCP stay as they are. The script upload of the API and of MCP has the same `alerts` field, and the **Alerts** page shows which ones come from code.
- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- b5b54bc: Crons can run in local time: prefix an expression with `CRON_TZ=<IANA zone>`, e.g. `CRON_TZ=Europe/Lisbon 0 8 * * *`. Daylight saving changes are handled; expressions without the prefix stay in UTC.
- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- bca661e: More control from the dashboard, the API and MCP: a Control tab with a button for each public method of the script and the webhooks of the device, and KV entries that you can add, edit and delete.
- 15dde7f: Support for the ESP32-S3: set `deviceType: "esp32s3"`, flash it with `devicesdk flash` or from the dashboard, and update it over the network. It was tested in an emulator, not yet on a real board.
- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- bbf8ae3: Home Assistant `number` entities: declare one with a `method` and, if you want, `min`, `max` and `step`, and Home Assistant sends the value to that method of the script.
- 7f7995d: Add ready-made I2C sensor drivers to `@devicesdk/core/i2c`: BME280/BMP280, SHT3x, BH1750, ADS1115 and INA219, plus the `I2cSensor` base class for your own and hex byte helpers (`toHexBytes`, `parseHexBytes`, ...).
- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- 628aa30: Read and write Modbus RTU devices, such as energy meters, industrial sensors and relay boards, with `ModbusRtu` from `@devicesdk/core/modbus` and an RS485 module on a UART port. No new firmware is needed.
- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 17abce6: The dashboard has a real code editor: syntax highlighting and errors marked on their line as you type (`POST .../script/check`).

  Deploying from the dashboard works again; it was always refused, because it sent no class name and the templates are TypeScript. The server now accepts one JavaScript or TypeScript file that imports `@devicesdk/core`, also through MCP, and picks the exported class when `entrypoint` is missing. The temperature and I2C templates were rewritten for commands that the firmware has.

  A command that `onDeviceConnect` waits for now gets its response at once. Before, the first one took 5 seconds and left the crons stopped until the next connection.

- 6dc0f2f: Automations with several boards in the gallery: a wireless light switch, a heater with the sensor in another room, more leak sensors for one valve, and a good night button. The dashboard asks which device does each part; the API and MCP take it in `links`. Scenarios of `devicesdk test` and `devicesdk_simulate` have pretend `devices`, and check or return the `calls` to them.
- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

### Patch Changes

- f93166b: Call device script methods from outside: `POST /v1/projects/:project/devices/:device/call/:method` and `devicesdk call` run a public method and return its value, and `devicesdk webhook create|list|delete` manages signed webhook URLs that do the same for third parties without an API token. A method call to an offline device now runs the currently deployed script version.
- e72a2f1: `console.error("...", error)` in a device script now writes the message of the error to the device log instead of `{}`. `devicesdk test --timeout` has an effect. The `AGENTS.md` that `devicesdk init` writes and the one in `@devicesdk/core` match what the server and the boards do. The pin types of the ESP32 boards leave out the pins that the firmware refuses, and have the right LED and analog pins of the ESP32-C61.
- 7bd8ce6: Displays: `SSD1306` turns off pixels that were lit in an earlier command, and `NextionDisplay` sets colors, reads numbers and texts with `get`, and reports the errors of the panel. `setNumber` now refuses decimals, which the panel never accepted.

  CLI: `deploy --device` creates a new device, the smoke report of `test` has the commands, logs, state and KV, and `--json` prints only JSON in `flash`, `tls` and `ota`. `backup download --out -` refuses `--json`.

  Server: a command to a device with refused firmware answers `firmware_too_old`, `conflict` is no longer marked as safe to retry for MCP clients, a digital `getPinState` updates `gpio_pin_<n>`, mDNS does not announce the addresses of Docker, and the login works on a plain HTTP server without `SECURE_COOKIES=false`. New projects and devices have names of up to 32 characters, which is what a board can store.

- 2fb4d19: The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

  `devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.

- c23b896: Bound the handshake `limits` and `telemetry` objects to serialized UTF-8 byte budgets (`MAX_HANDSHAKE_LIMITS_BYTES` 1024, `MAX_HANDSHAKE_TELEMETRY_BYTES` 2048), keeping known fields and dropping excess unknown extras instead of rejecting the device. Add a shared `WS_MAX_PAYLOAD_BYTES` (64 KiB) receive cap to the Bun server (`maxPayloadLength`) and `devicesdk dev` (`maxPayload`).

## 2.0.0

### Major Changes

- 4078b15: Remove the unused `FakeDevice` class from `@devicesdk/core/harness`; the
  package is at 1.6.0, so removing a public export is a semver-major change.

  Migration: use `createHarness` and the `DeviceHarness` API for headless device
  tests. The harness keeps `defaultResponse` and `ALL_HARNESS_COMMANDS` for
  scenario defaults and capability discovery.

### Minor Changes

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

- fee8177: Add shared engine-convergence helpers to `@devicesdk/core`:
  - `parseDeviceHandshake`, `handshakeRejectionMessage`, `WS_CLOSE_FIRMWARE_TOO_OLD`
    and the handshake matrix/result types for runtime adapters that need the same
    mandatory `device_connected` validation as the server (no zod dependency).
  - `armCronTimer`, `CRON_REARM_FLOOR_MS`, `cronRearmTarget`, `cronTimerDelay`
    and the timer handle/options types for adapters: long delays hop in 32-bit-safe
    chunks and past/equal fire times are floored to a 1 second re-arm.
  - `DEFAULT_COMMAND_TIMEOUT_MS` (5000) and `DEFAULT_MAX_PENDING_COMMANDS` (100)
    exported from `@devicesdk/core/engine` so adapter fallbacks share the engine
    defaults instead of duplicating literals.
  - `defaultCommandResponse` plus `DEFAULT_TEMPERATURE_CELSIUS` (21.5),
    `DEFAULT_DHT_HUMIDITY_PCT` (45), `DEFAULT_ANALOG_READ` (2048) and
    `DEFAULT_ONEWIRE_ROM` (`28FF641E8D3C4A41`) for shared simulators and the
    headless harness. The simulation UI and harness now use the same deterministic
    defaults: 21.5°C temperature, 45% relative humidity, 2048 analog midpoint,
    and no random jitter. The simulator also handles and announces
    `set_pin_config` (acknowledged with the shared default response).

- 0743251: Allow firmware to include optional boot `telemetry` (uptime, free heap, RSSI,
  reset reason) in the `device_connected` handshake. The field is additive and
  omitted when not supplied, so existing servers and emitters are unaffected.
- 146764d: Add the shared device engine (`@devicesdk/core/engine`) and run the headless harness on it: FIFO dispatch, console capture, cron parsing, KV rules, inter-device RPC depth and validated command sending now have one implementation.
- cd4f14d: Run the server device runtime on the shared engine: DeviceSession keeps the WebSocket handshake, watchers, SQLite persistence, state/last_error/usage and crash isolation; script loading, FIFO dispatch, crons, RPC depth and command semantics come from `@devicesdk/core/engine`.

  Inter-device RPC now enforces `MAX_CALL_DEPTH=3` for real: a cycle (A -> B -> A) or a chain deeper than 3 hops fails with "Inter-device RPC call depth limit (3) exceeded" instead of recursing indefinitely. This is a behaviour change for scripts that relied on the old unbounded path.

  The private `@devicesdk/device-engine` wrapper is removed; the server imports `@devicesdk/core/engine` directly. Server-adapter seams on the engine (`gateCommand`, `isConnectionAlive`, `setCapabilities`, `sendCommandAndWaitRaw`, `rejectPendingCommands`, sink `error`) are marked `@internal` and are not part of the user-facing script API.

  A device script whose `onDeviceConnect` never resolves no longer hangs the server: handshakes and engine-ready waits are bounded at 5 seconds. REST/MCP commands and the deploy reboot then use the direct socket path while the handler is still pending; lifecycle hooks for that device remain queued in its FIFO until the handler settles.

  While a `onDeviceConnect` is pending, crons stay unarmed until a new deploy or reconnect completes the connect; a second handshake is collapsed while a connect is already in flight.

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
    fit the six NVS pages: the page/chunk model needs three blob pages plus the GC
    page (4/6), while the full 2-key/3-CA store needs 7/6. 8 MB boards keep the full profile. Boot uses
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

- 554c74f: Expose handshake telemetry in the device status API. Firmware may now include
  `largest_free_block_bytes` next to `uptime_ms`, `free_heap_bytes`, `rssi_dbm`
  and `reset_reason`, and `GET /v1/projects/:p/devices/:d/status` returns the
  last handshake's `telemetry` object (live only, `null` until the device
  reconnects; malformed telemetry is still dropped without rejecting the
  handshake).

### Patch Changes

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

- e95d153: Align the public contract with the self-hosted server:
  - `PROJECT_ID_REGEX`/`DEVICE_ID_REGEX` now match the server's slug schema
    (`^[a-z][a-z0-9-]{0,35}$`, 1..36 chars) instead of the old cloud-era 3..64,
    and `asProjectId`/`asDeviceId` throw a consistent, documented error (a
    `TypeError` for non-strings).
  - `RemoteDevices` is exported again so users can type inter-device RPC maps;
    `onAlarm` remains a lifecycle method excluded from the remote interface
    (the server blocks it from RPC).
  - The docs no longer promise an offline command queue: the runtime does not
    queue commands, so void sends throw and response-awaiting sends reject while
    the device is disconnected. Remote RPC invocations are documented as running
    outside the per-device serialized event queue.

- 756bba5: Clean up the shared engine surface: one `assertRpcCallDepth` helper for the
  server/harness/CLI bridges, test adapters moved to
  `@devicesdk/core/engine/testing`, unused exports removed from the engine index,
  and the duplicated server KV limits deleted. Documentation for the engine,
  ports, internal seams and the `stripInternal` decision is in
  `packages/core/docs/engine.md`.

  Breaking internal surface: the public `@devicesdk/core/engine` index no longer re-exports `MemoryKv`, `MemoryStorage`, `MemorySink`, `FakeClock`, `createEngine`, `createWorker`, `makeDevicesProxy`, `currentRpcDepth`, `runWithRpcDepth`, `BLOCKED_METHODS` or `asLogSink`. Test adapters moved to `@devicesdk/core/engine/testing`; the other helpers remain available from their source modules to in-repo adapters. User scripts are unaffected (they import from `@devicesdk/core` / `@devicesdk/core/harness`).

- c10e8b8: OTA signing keys, canonical manifests and trust history (P2 of plans/017).
  - Server: generates an active + standby ECDSA P-256 pair on first boot
    (`.ota-signing-key`, 0600) and persists the signed initial `trust_update`
    (`trust_seq=1`, both public keys, no CAs until P4). `key_id` is the first 8
    bytes of SHA-256(SPKI DER). The standby private key can be exported once
    encrypted with scrypt/AES-256-GCM; the server deletes its copy only after the
    client writes and decrypts the blob and confirms with a hash of the decrypted
    PEM, so a lost response is repeatable; pending state expires after 15 min and
    five failed proofs; confirm responses keep the real `mismatch`/`expired`/
    `locked`/`no_pending` code and map disk errors to 500. Key files are written
    atomically (0600) and loaded with mode/owner checks; unreadable keys fail
    startup, while OTA routes answer 503 and Pico/UF2 downloads keep working.
  - Canonical JSON (`format`/`type`/fixed field order) and DER ECDSA signatures
    for `ota_manifest` and `trust_update`; signing refuses size/sha256
    mismatches, downgrades, +1000 build jumps, bad versions and duplicate bytes,
    serializes concurrent signs per target, and requires a GitHub build
    attestation on a private 0600 snapshot of the artifact, pinned to the release
    workflow/ref with a 60 s timeout (`gh attestation verify`; the test seam is
    ignored outside NODE_ENV=test). The firmware workflow now emits
    `actions/attest-build-provenance` (pinned by commit) for the merged/app
    binaries; the release publishes those same artifact bytes; firmware releases
    published before this change have no attestation, so they cannot be signed
    until rebuilt and republished.
  - Admin API (scope `admin`, rate-limited, audited): list public keys, export +
    confirm standby, sign release, list signed manifests and trust history.
    Backups that contain signing keys now require a passphrase; this is a
    deliberate break after the first boot with keys. Rotation of the active key
    via trust_update is deferred to P3. MCP tools and `devicesdk ota`
    subcommands mirror the surface; private keys are never returned.
  - Device `POST /ota` (scope `hardware` + confirm) validates the `ota`
    capability, 8 MB flash and current build, selects a signed manifest and
    returns a plan without sending it (P3 performs the transfer).
  - USB firmware downloads patch TRUST_BLOCK with the active+standby key slots
    and current trust_seq instead of the neutral placeholder; the OTA guard runs
    only for ESP32 images so a broken trust state never blocks Pico/UF2.
  - Shared Node/mbedTLS vectors cover both canonical documents; host gtest
    verifies them with mbedTLS and rejects type/field/signature mutations.

- aeeab17: Harden the ESP32 client against server restarts, malformed frames and
  half-open links: reconnect after a server-initiated close, back off with
  jitter, suspend a rejected token instead of hammering it, reject deeply nested
  JSON before parsing, accept frames of exactly the announced 4608 bytes, handle
  fragmented WebSocket messages, answer malformed commands with `command_error`,
  never drive flash/console pins, and add an opt-in diagnostic heartbeat.

  Behaviour changes worth noting: SPI/UART payloads with more than 1024 entries
  are now rejected with `command_error` instead of being silently truncated, and
  `uart_read.timeout_ms` above 10 s is rejected by both the firmware and the
  core-side `uartRead()` helper (previously accepted up to 60 s), and SPI,
  OneWire and DHT commands on a reserved flash/console pin now fail with
  `command_error` instead of being configured. The REST command endpoint now
  validates the body with the shared core validator and answers `400
invalid_argument` (with a hint) instead of forwarding invalid fields to the
  device, and hex byte arrays are capped at 1024 entries. The reassembly state
  machine moved to `main/ws_rx_state.c` and the reconnect policy to
  `main/ws_reconnect.c`, so both are host-tested.

- 3fea3d8: Stop `DeviceEngine.dispose()` from leaking writes after disposal: console
  output captured by an in-flight handler, sink logs/errors/state, KV writes and
  cron schedule updates now respect the disposed guard for every adapter.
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

- d3f21b0: Fix backup/restore of the full OTA key set and add an automated restore drill.
  - Core: recognize every server secret file the backup writer emits under
    `data/` (`.api-token-secret`, `.ota-signing-key`, `.ota-signing-key.pub`,
    `.ota-signing-key.standby`, `.ota-signing-key.standby.pub`,
    `.ota-signing-key.standby.exported`) as a `secret` archive entry, and share
    that list through `BACKUP_SECRET_FILES`.
  - Server: restore replaces every backing server secret file and no longer
    writes `.api-token-secret` into `DATA_DIR` while loading CLI config, so a
    refused restore or `--dry-run` leaves the target untouched.
  - Tests/docs: add `scripts/restore-drill.ts` and an e2e drill covering an
    encrypted backup into a second disposable instance with secrets, API/device
    credentials, scripts, KV, OTA/TLS trust validation and negative cases.

  Compatibility: backups created by the old writer with OTA signing keys (the
  standby key files were recorded with `kind: null`) remain invalid and must be
  regenerated with the fixed server; this change does not repair old archives.

- 18ce92a: Unify the mandatory `device_connected` handshake validator on `@devicesdk/core`.
  - The server now imports the shared core parser instead of keeping its own zod copy, and the wire envelope lets raw handshake payloads reach that parser. Rejection codes and error/close-reason messages stay byte-identical to the previous server validator, including advisory `limits`/`telemetry` passthrough and safe-integer bounds. `device_connected` frames with a `null` or array payload are now rejected with close code `4400` and `firmware_too_old` (previously they logged "Invalid device message" and left the socket open).
  - The simulator validates its handshake through the same shared parser.
  - A shared 36-case conformance table now runs against the core parser, the real server WebSocket handshake, and the simulator, and the existing core/server parity test remains on the same table.

## 1.6.0

### Minor Changes

- eefbd27: Add a shared `DeviceType` union and firmware/device-type reporting to `devicesdk status`: the status table now shows the FIRMWARE column (firmware version and device type reported by the device) and JSON output gains `firmwareVersion` / `deviceType`.

## 1.5.0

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

## 1.4.6

### Patch Changes

- 99ed8dc: Remove the legacy `docs/public/` directory and the `apps/website` `/docs/` mount. Documentation now lives exclusively in `apps/docs` and is served from `https://docs.devicesdk.com`. The marketing site redirects all `/docs/*` URLs to the new subdomain with the path preserved, and the API reference stays on the main site at `/api/`. The server docs FTS index, README, and hardcoded docs links across the codebase are updated to point to the new docs location.

## 1.4.5

### Patch Changes

- 79dcc96: Update all GitHub repo and Docker image references from `device-sdk/devicesdk-monorepo` to `device-sdk/devicesdk` following the GitHub repository rename.

## 1.4.4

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

## 1.4.3

### Patch Changes

- 874cd73: Follow-up docs cleanup: fix stale cloud-era references that survived the
  self-host pivot.
  - **Public docs (`docs/public/`)**: corrected `troubleshooting.md` (dropped
    "edge script/edge location", Cloudflare-era queues, the dead
    `status.devicesdk.com` status page, the hardcoded port-443 firewall note, and
    the request-quota framing - the server only rate-limits auth brute-force);
    fixed `concepts/env-vars.md` (`DeviceSender` → `DeviceEntrypoint` + import),
    `guides/home-assistant.md` (`defineConfig` import from `@devicesdk/cli`, repo
    URL), `cli/init.md` (documented the real `--no-git` flag, removed the
    non-existent `--name`), `cli/deploy.md` (removed the non-existent
    `deploy --version`), `hardware/esp32-c61.md` (`devicesdk-client.bin` →
    `esp32c61-client.bin`), broken `github.com/device-sdk` org-root links, and a
    stray `</content></invoke>` artifact at the end of `resources/faq.md`. Trimmed
    the obsolete Cloudflare/Durable-Object/OAuth "Platform Roadmap" section from
    the (unpublished) `docs/public/ROADMAP.md`.
  - **Marketing site (`apps/website`)**: removed the dead cloud-billing model from
    the Solutions page ("Estimated cost / Free tier / ~$0.60/month / daily limit"
    → "Self-hosted"); fixed `export default class` hero/product code samples to
    the required named `export class`; "cloud KV" → "device KV"; rewrote the
    website `README.md` (it still described the old pure-HTML/jQuery/Wrangler
    setup - it's a Hugo + Tailwind site now, still deployed to Cloudflare Pages).
    Also pointed every "GitHub" link (the `githubUrl` param, nav/footer menus,
    footer license link, about page, terms/privacy) at the repo
    (`device-sdk/devicesdk`) instead of the bare org root, and aligned a
    "KV namespace" → "KV store" code comment with the rest of the self-host copy.
  - **Package READMEs**: `@devicesdk/core` ("sandboxed serverless runtime" →
    in-process on the self-hosted server), `@devicesdk/cli` (`login` now needs
    `--host`), `@devicesdk/mcp` (`auth.json` → `credentials.json`).
  - **Firmware (`firmware/pico/README.md`)**: rewrote the stale "devicesdk-client"
    README (cloud backend, port 8787, personal absolute paths) and scrubbed the
    committed Wi-Fi credentials / API tokens it documented. Docs only - no
    firmware behavior change.
  - **Firmware (`firmware/esp32/`)**: rewrote the bare ESP-IDF "Hello World"
    `README.md` into a real DeviceSDK ESP32 firmware doc, rewrote the
    Pico-porting-guide `IMPLEMENTATIONS.md` into an accurate ESP32 architecture
    reference, deleted the redundant `PROJECT_SUMMARY.md` (leaked personal path +
    wrong CC0 license claim), and dropped the obsolete Cloudflare Durable-Object
    billing rationale from a `config.h` comment. Docs/comment only.

- 3a72934: Self-host release readiness pass
  - Added `KNOWN_NOT_ISSUES.md` documenting the npm Trusted Publishers release setup.
  - Fixed dashboard token snippet and redirect allow-list for custom self-hosted origins.
  - Added `apps/server/.env.example` and a `TRUST_PROXY` setting so rate limiting safely handles reverse proxies.
  - Removed stale cloud-era wording from `@devicesdk/core`, the CLI `init` template, and `examples/AGENTS.md`.
  - Corrected OTA firmware claims in docs until the feature ships.
  - Updated `TROUBLESHOOT.md` to reference self-hosted dashboard URLs and generic proxy/CDN guidance.
  - Added `data/` directories to `.gitignore`, pinned the Bun version in `Dockerfile` to `1.3.14`, and renamed `durableObjectStub.ts` to `deviceHandle.ts`.
  - Documented the intentionally skipped migration `0003` in `apps/server/migrations/README.md`.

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

## 1.4.2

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

## 1.4.1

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

## 1.4.0

### Minor Changes

- d03b5ae: Major AI-agent-friendliness pass across the SDK so users' coding agents (Claude, Cursor, Copilot, Aider, etc.) can work in DeviceSDK projects with the right context on the first try.

  **`@devicesdk/core`** - additive only:
  - Ships `AGENTS.md` inside the npm tarball (`node_modules/@devicesdk/core/AGENTS.md`) - version-matched API guidance for agents.
  - Ships the full `docs/` folder (guides, examples) inside the tarball.
  - JSDoc with runnable `@example` blocks added to every method on `DeviceSenderInterface`. Lifecycle hooks on `DeviceEntrypoint` (`onDeviceConnect`, `onDeviceDisconnect`, `onMessage`, `onCron`) now carry block-comment JSDoc that survives into the `.d.ts`.
  - New: branded ID types (`ProjectId`, `DeviceId`, `ScriptId`, `TokenId`) plus boundary constructors (`asProjectId`, `asDeviceId`, …) for nominal-style ID safety.
  - New: `OnboardLED = 99` constant for portable LED code across Pico W, Pico 2 W, ESP32-C3, ESP32-C61.
  - New: literal pin unions in `@devicesdk/core/devices/pico` (`PicoGpioPin`, `PicoAdcPin`, `PicoPwmPin`) and a new subpath `@devicesdk/core/devices/esp32` (`Esp32GpioPin`, `Esp32C3GpioPin`, `Esp32C61GpioPin`, etc.).
  - Expanded npm `keywords` and pointed `homepage` at `/docs/`.
  - Fixed: README hello-world snippet referenced a nonexistent `this.ctx.device.log` API; now uses `console.log` and properly types `onMessage(message: DeviceResponse)`.

  **`@devicesdk/cli`** - additive only:
  - `devicesdk init` now scaffolds `AGENTS.md`, `CLAUDE.md` (one-line `@AGENTS.md`), `.cursor/rules/devicesdk.mdc`, `.mcp.json` (preconfigured for `@devicesdk/mcp`), and a project `README.md`.
  - `devicesdk init` no longer scaffolds `onMessage(message: any)` - templates use `onMessage(message: DeviceResponse)` and demonstrate inter-device RPC.
  - `devicesdk build` now emits `import type { UserWorkerEnv }` instead of the deprecated `GetEnv` alias in `devicesdk-env.d.ts`.
  - New `--json` flag on `whoami`, `status`, `logs`, `env list` (output `{success, result|error}`). `logs --tail --json` emits NDJSON. `DEVICESDK_OUTPUT=json` works as a global toggle.
  - `DeviceSDKApiError` now carries an optional `docs` URL alongside the existing `code`. `parseErrorBody` extracts both. Added `invalid_cli_token` and `missing_credentials` to the auth-expired set so the CLI surfaces the right "run `devicesdk login`" hint.
  - Help text gained "More: <docs-url>" footers.

  **`@devicesdk/mcp`** - new package:
  - `npx -y @devicesdk/mcp` runs an MCP stdio server exposing 7 tools to coding agents: `devicesdk_whoami`, `devicesdk_status`, `devicesdk_logs_tail`, `devicesdk_env_list`, `devicesdk_env_set`, `devicesdk_deploy`, `devicesdk_docs_search`.
  - Each tool wraps the equivalent `devicesdk <cmd> --json` invocation; auth is inherited from the CLI's `~/.devicesdk/auth.json`.

  **`@devicesdk/api`** - additive only:
  - `apps/api/src/foundation/auth.ts` now returns differentiated, machine-readable error codes (`missing_credentials`, `invalid_token`, `invalid_cli_token`, `account_suspended`, `account_deletion_pending`) and a `docs` URL pointing at the new `/docs/errors/<CODE>/` pages, in place of the previous catch-all `"Authentication error"` string.
  - `DeviceSender` (`apps/api/src/durableObjects/lib/deviceSender.ts`) now validates pin/range/I2C/SPI/UART/WS2812 arguments synchronously before round-tripping to firmware. Bad calls (`setGpioState(999, "high")`, `setPwmState(0, 0, 5.0)`, malformed I2C addresses, `pioWs2812Update([[256, 0, 0]])`, etc.) now throw a typed error with `code: "invalid_argument"` and a `docs` URL instead of silently returning a `command_error` event.

  **Behaviour change to note**: scripts that previously relied on `setGpioState(badPin, …)` round-tripping and surfacing as a `command_error` event in `onMessage` will now throw synchronously from the `await` site. Catch the error or fix the argument - the `docs` field on the thrown Error points at the right reference page.

  **`@devicesdk/website`** - content + agent affordances:
  - `/llms.txt` (curated index) and `/llms-full.txt` (full doc concat) now generated by Hugo. Per-page Markdown mirrors land at `<page-url>/index.md` so agents can fetch raw docs without parsing HTML.
  - New cookbook at `/docs/recipes/` with 10 task-shaped, single-page recipes (BME280, button→LED, KV counter, daily cron summary, WS2812 rainbow, OLED display, Discord webhook, HA entity, two-device RPC, watch device logs).
  - New CLI doc pages: `/docs/cli/dev/`, `/docs/cli/build/`, `/docs/cli/login/`. New guide `/docs/guides/using-i2c/`. New single-page reference `/docs/concepts/device-api/`. New error reference under `/docs/errors/`.
  - Changelog moved from `/docs/resources/changelog/` to `/docs/changelog/` (301 redirect added).
  - Fixed `/docs/concepts/architecture/` page that documented a fictional `gpio_write` message protocol - now shows the real `set_gpio_state` shape and the typed helper `setGpioState`.
  - Fixed `/docs/quickstart/` page that had two `## Step 4` headings.

## 1.3.0

### Minor Changes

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

## 1.2.1

### Patch Changes

- fd6e829: ESP32-C3 0.42″ OLED ergonomics + local-dev fixes:
  - **firmware/esp32**: paint boot status (`Booting` → `WiFi` → `Server`) on the on-board OLED for FN4 / "0.42 OLED" boards. The firmware probes `0x3C` at boot via `i2c_master_probe`; boards without an OLED (DevKitM-1) get a fast NACK and silently skip. Replaces the WS2812-only feedback that was invisible on FN4 boards (no LED wired to GPIO 8).
  - **firmware/esp32**: detect plain-HTTP local API hosts (`<lan-ip>:<port>`) and dial `ws://` instead of `wss://`, so flashing against `localhost:8787` works without a TLS cert.
  - **@devicesdk/api**: throw an explicit error from the `/v1/auth/google` route when `GOOGLE_ID`/`GOOGLE_SECRET` are missing - Sentry captures the misconfiguration cleanly instead of returning a generic chanfana validation error.
  - **@devicesdk/core**: update `columnOffset` comments to point at `28` (most common on FN4 0.42″ boards) and note `30`/`32` variants exist.
  - **@devicesdk/website**: document `columnOffset: 28` for the 0.42″ 72×40 panel and add a troubleshooting note for the leftmost vertical-stripe artifact (panel-offset mismatch / stale RAM).

## 1.2.0

### Minor Changes

- e53d79f: Add `columnOffset` / `pageOffset` options to the SSD1306 driver and the `display_update` wire command, so panels whose glass doesn't start at RAM column/page 0 can render correctly.

  This unblocks the 0.42″ 72×40 SSD1306 OLED used on many ESP32-C3 dev boards (the glass sits at `columnOffset: 30`). Existing 128×64 / 128×32 integrations are unaffected - offsets default to 0 and are only emitted on the wire when non-zero.

  On the firmware side, both the ESP32 and Pico `display_update` handlers now accept the two new optional payload fields and apply them to the controller's column/page address ranges. The dimension validator on the Pico was also relaxed from "128×32 or 128×64 only" to "any width ≤128 and height ≤64 that's a multiple of 8" so narrow panels like 72×40 are no longer rejected at the boundary. The SH1106 code path preserves its implicit `columnOffset: 2` default, keeping existing SH1106 integrations pixel-identical.

## 1.1.2

### Patch Changes

- 23b8924: - Fix `devicesdk init` template: declare `@devicesdk/core` as a runtime dep of the CLI so resolved versions reflect the installed package (was hardcoded `^0.0.1`); install with the package manager that invoked the CLI (pnpm, yarn, npm, or bun) via `npm_config_user_agent` detection.
  - Expose `./package.json` in `@devicesdk/core` package exports so version lookups via `createRequire` / `require.resolve` work under Node's `exports`-enforced resolution.
  - Return a 500 JSON error when UF2 firmware validation fails after patching, instead of a 200 response with an `X-Firmware-Validation: failed` header that most clients would ignore.
  - Add a safety comment in the device Durable Object explaining the in-memory `logWatchers` cleanup behavior across hibernation.

## 1.1.1

### Patch Changes

- 618636f: Add error handling for DO RPC calls, R2 operations, and script validation; fix npm package metadata and README
- 6ba99ed: Security and quality improvements for public launch: 401 session handling, logout error handling, UF2 validation surfacing, redirect URL validation consolidation, security headers, privacy policy, terms of service, CLI version fix, and core README update.

## 1.1.0

### Minor Changes

- c9a38e3: Add cron-style scheduling for device scripts via `crons` property and `onCron()` lifecycle method.

  Device scripts can now declare named cron schedules using standard 5-field cron expressions. The runtime automatically manages DO alarms to fire `onCron(name)` at the scheduled times.

  ```typescript
  class MyDevice extends DeviceEntrypoint {
    crons = {
      heartbeat: "*/5 * * * *", // every 5 minutes
      dailyReport: "0 8 * * *", // every day at 08:00 UTC
    };

    async onCron(name: string) {
      if (name === "heartbeat") {
        const reading = await this.env.DEVICE.i2cRead(0, "0x76", 6);
        console.info("Sensor:", reading);
      }
    }
  }
  ```

- 9ab6698: Add hardware peripheral support: SPI, UART, watchdog timer, on-die temperature sensor, I2C batch write (ESP32), and PIO WS2812 addressable LEDs (Pico). Includes full-stack implementation across firmware, core types, device sender, API, CLI inspect REPL, and simulator.
- 00991a8: Add Home Assistant integration support across the stack:
  - **Generic watch WebSocket** (`GET /v1/projects/:projectId/devices/:deviceId/watch`) delivers real-time `status`, `log`, and structured `state` events over a single hibernation-friendly connection. Replaces the legacy SSE log stream as the canonical real-time primitive. The dashboard now uses this endpoint.
  - **`emitState(entityId, value)` SDK method** on `DeviceSenderInterface` lets device scripts publish structured telemetry to watchers (custom sensors, I2C readings, derived values).
  - **Auto-emitted state events** for built-in hardware messages: `gpio_state_changed`, `pin_state_update`, and `temperature_result` are broadcast as structured `state` events without requiring `emitState` calls.
  - **`HaEntityDeclaration` types** in `@devicesdk/core` for declaring Home Assistant entities.
  - **`ha.entities` config key** in `devicesdk.ts` - the CLI's `deploy` command uploads these declarations to the new `GET/PUT /entities` endpoints after a successful script push.

- 1c28cba: Add project-scoped environment variables for device scripts.

  Device scripts can now access secrets via `this.env.VARS.get("KEY")` without hardcoding them in source code. Variables are managed per-project with CLI commands (`devicesdk env set KEY=VALUE`, `env list`, `env unset KEY`) and stored securely outside of device scripts.

## 1.0.0

### Major Changes

- bc3493a: Add device logging pipeline: console.log/info/warn/error/debug in user device scripts are automatically captured, persisted to per-device storage, served via GET /v1/.../logs endpoint, and displayed in dashboard Logs tab.

  Breaking: removed `LoggerInterface` and `LOGGER` from `UserWorkerEnv` in `@devicesdk/core`. Use `console.log`/`console.info`/etc. instead of `this.env.LOGGER.info()` - logging is now handled transparently via console override.

### Minor Changes

- bdd52f7: Add inter-device communication (RPC): devices within the same project can call public methods on each other via `this.env.DEVICES["slug"].method()` with full TypeScript autocomplete, return types, and graceful offline handling.

  ### `@devicesdk/core`
  - New type `RemoteDevice<T>` - extracts public non-lifecycle methods from a device class
  - New type `GetEnv<ProjectDevices>` - generates the full `Env` type with `DEVICE` and `DEVICES` bindings
  - `DeviceEntrypoint` now accepts an `Env` type parameter for type-safe inter-device access

  ### `@devicesdk/api`
  - New `DevicesBridge` WorkerEntrypoint routes RPC calls between Durable Objects
  - `BaseDevice.handleRemoteCall()` loads user scripts and dispatches method calls
  - `classProxy` generates nested JS Proxy for `this.env.DEVICES` and exposes `callMethod` with lifecycle method blocking
  - Max call depth of 3 prevents infinite cycles (A → B → A)

  ### `@devicesdk/cli`
  - `devicesdk build` now generates `devicesdk-env.d.ts` alongside `devicesdk.ts` with `ProjectDevices` type map and `Env` helper

  ### Examples

  ```typescript
  // src/devices/sensor.ts - call a method on another device
  import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";
  import type { Env } from "../../devicesdk-env";

  export class Sensor extends DeviceEntrypoint<Env> {
    async onMessage(msg: DeviceResponse) {
      if (msg.type === "gpio_state_changed" && msg.payload.pin === 20) {
        // Type-safe! Autocomplete shows turnOn, turnOff, updateDesiredState
        const result = await this.env.DEVICES["light-controller"].turnOn();
        console.info("Light turned:", result.status);
      }
    }
  }
  ```

  ```typescript
  // src/devices/light.ts - expose methods for other devices to call
  import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";
  import type { Env } from "../../devicesdk-env";

  export class LightController extends DeviceEntrypoint<Env> {
    async turnOn() {
      await this.env.DEVICE.setGpioState(5, "high");
      return { status: "on" as const };
    }

    async turnOff() {
      await this.env.DEVICE.setGpioState(5, "low");
      return { status: "off" as const };
    }

    // KV writes work even when hardware is offline
    async updateDesiredState(state: { brightness: number }) {
      await this.env.DEVICE.kv.put("desired", state);
    }

    async onDeviceConnect() {
      const desired = await this.env.DEVICE.kv.get<{ brightness: number }>(
        "desired",
      );
      if (desired) {
        console.info("Applying saved brightness:", desired.brightness);
      }
    }

    async onMessage(msg: DeviceResponse) {}
  }
  ```

  ```typescript
  // devicesdk.ts - no changes needed, just define your devices
  import { defineConfig } from "@devicesdk/cli";

  export default defineConfig({
    projectId: "smart-home",
    devices: {
      "light-controller": {
        main: "./src/devices/light.ts",
        entrypoint: "LightController",
        deviceType: "pico-w",
        wifi: { ssid: "...", password: "..." },
      },
      sensor: {
        main: "./src/devices/sensor.ts",
        entrypoint: "Sensor",
        deviceType: "pico-w",
        wifi: { ssid: "...", password: "..." },
      },
    },
  });
  ```

  Run `devicesdk build` to generate `devicesdk-env.d.ts` with the `Env` type, then import it in your device files.
