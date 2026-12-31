# @devicesdk/cli

## 1.1.0

### Minor Changes

- 4334ecc: Alerts by value can be in `devicesdk.ts`: add `alerts` to a device, and `devicesdk deploy` sends them with the script. They belong to the version, so a rollback brings back the earlier ones. Alerts from the dashboard, the API and MCP stay as they are. The script upload of the API and of MCP has the same `alerts` field, and the **Alerts** page shows which ones come from code.
- c7635d3: Automatic rollback: when a new script version fails in its first minute (it does not load, `onDeviceConnect` throws, it blocks its thread, or it throws three times), the server goes back to the last version that worked, restarts the device and sends an alert. `devicesdk status`, the dashboard and MCP say which version failed and why. Turn it off per device with `auto_rollback`.
- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- b5b54bc: Crons can run in local time: prefix an expression with `CRON_TZ=<IANA zone>`, e.g. `CRON_TZ=Europe/Lisbon 0 8 * * *`. Daylight saving changes are handled; expressions without the prefix stay in UTC.
- 41affb3: Daily backups: the server creates one encrypted backup a day and keeps the last 7, with optional copies to another folder (`BACKUP_COPY_DIR`) or an S3-compatible bucket (`BACKUP_S3_*`). A failure is tried again every hour and sends an alert. `devicesdk backup run` and the MCP tool `devicesdk_backup_run` run it now, and `backup list` shows its state.

  Fix: `bun run restore --force` works again on a server that has signing keys, which every server creates. It was refused with `passphrase_required`.

- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- f93166b: Call device script methods from outside: `POST /v1/projects/:project/devices/:device/call/:method` and `devicesdk call` run a public method and return its value, and `devicesdk webhook create|list|delete` manages signed webhook URLs that do the same for third parties without an API token. A method call to an offline device now runs the currently deployed script version.
- 15dde7f: Support for the ESP32-S3: set `deviceType: "esp32s3"`, flash it with `devicesdk flash` or from the dashboard, and update it over the network. It was tested in an emulator, not yet on a real board.
- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- 7d559ed: The CLI finds servers on your network with any name and port, and connects with HTTPS when they use it. The server announces itself as the service `_devicesdk._tcp` (DNS-SD). If there are several servers and none is called `devicesdk`, the CLI lists them and asks you to choose. The dashboard and the docs have the new logo.
- bbf8ae3: Home Assistant `number` entities: declare one with a `method` and, if you want, `min`, `max` and `step`, and Home Assistant sends the value to that method of the script.
- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 2fb4d19: The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

  `devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.

- 7f53556: Update device firmware from the dashboard: the new Firmware tab of a project shows what each device runs and updates one device or all of them. `devicesdk ota status` and `ota update` accept a project without a device, and `ota sign` only needs the target.

  OTA signing now works in the Docker image: the server checks the GitHub build attestation itself instead of calling `gh`.

- 6dc0f2f: Automations with several boards in the gallery: a wireless light switch, a heater with the sensor in another room, more leak sensors for one valve, and a good night button. The dashboard asks which device does each part; the API and MCP take it in `links`. Scenarios of `devicesdk test` and `devicesdk_simulate` have pretend `devices`, and check or return the `calls` to them.
- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

- a5f6ff2: Change an ESP32's Wi-Fi from a phone. A device that can't join its network opens its own WPA2 network with a setup page for the Wi-Fi and server address. The dashboard's **Change Wi-Fi** button and `devicesdk wifi <device>` show its name and password. Leave the Wi-Fi name empty when flashing from the dashboard to set it up later.

  ESP32 boards can now join open Wi-Fi networks, and `devicesdk flash --host https://...` no longer writes the `https://` into the device, which kept it from connecting.

### Patch Changes

- 01535a9: Gallery of 26 ready-made automations (lights, climate, garden, doors and security, energy and appliances). Each has parts, the wiring for every supported board and a tested script. In the dashboard, **Gallery** installs one on a new or existing device with its alerts, Home Assistant entities and panel cards, and the script editor uses them as templates. The API has them in `GET /v1/examples`, MCP in `devicesdk_list_examples` and `devicesdk_get_example`.
- 9d8cc04: Classify TLS and URL-scheme failures from fetch/WebSocket error causes into stable JSON error codes with actionable hints: `tls_untrusted_ca` (self-signed/untrusted CA, with safe procurement of `DATA_DIR/tls/ca.pem`, OpenSSL fingerprint comparison on the server vs the received file, and `NODE_EXTRA_CA_CERTS` set before Node starts), `tls_hostname_mismatch`, `tls_cert_expired`, `tls_cert_not_yet_valid`, `tls_required` (only after a probe confirms the target host/port actually speaks TLS, with a token-revocation warning for untrusted networks), `plaintext_server` (`https://` against a server answering plain HTTP, with `http://` only for an explicit plaintext server) and `tls_identity_unavailable` (`tls status` without `--insecure` or `tls fingerprint` against `http://` where the probe finds a plain HTTP endpoint with no TLS identity to inspect, or an unreachable endpoint with no TLS claim, with a hint requiring an `https://` URL for TLS or an HTTPS reverse proxy). Applies across CLI commands and flows including `login`, `whoami`, `env`, `inspect`, deploy uploads, direct download helpers, `tls status`/`tls fingerprint` over `http://`, and `logs`/`state` WebSockets; existing HTTP error codes are unchanged. `tls status --insecure`, `tls export-standby` and `tls confirm-standby` keep their existing `http://` auth ordering and exit codes, and still report `tls_required` through the shared classifier when the endpoint speaks TLS. WebSocket `logs`/`state` wait for error classification before any reconnect (no `Reconnecting` or second socket during a probe, fatal TLS errors surface their code/hint and are not retried, transient `--tail` errors reconnect, and the final attempt preserves a classified code/hint). Help text and examples now show `https://` for the default TLS server and explain `http://` only for explicit plaintext development servers; bare hosts and mDNS discovery keep the backwards-compatible `http://` default and fail with `tls_required` plus the exact `https://`/`NODE_EXTRA_CA_CERTS` fix instead of a cryptic `fetch failed`. Root local scripts pin `https://localhost:8080`, and `CONTRIBUTING.md` documents the explicit plaintext server and direct CLI commands because the dashboard dev server defaults to `http://localhost:8080`.
- bca661e: More control from the dashboard, the API and MCP: a Control tab with a button for each public method of the script and the webhooks of the device, and KV entries that you can add, edit and delete.
- e72a2f1: `console.error("...", error)` in a device script now writes the message of the error to the device log instead of `{}`. `devicesdk test --timeout` has an effect. The `AGENTS.md` that `devicesdk init` writes and the one in `@devicesdk/core` match what the server and the boards do. The pin types of the ESP32 boards leave out the pins that the firmware refuses, and have the right LED and analog pins of the ESP32-C61.
- 7bd8ce6: Displays: `SSD1306` turns off pixels that were lit in an earlier command, and `NextionDisplay` sets colors, reads numbers and texts with `get`, and reports the errors of the panel. `setNumber` now refuses decimals, which the panel never accepted.

  CLI: `deploy --device` creates a new device, the smoke report of `test` has the commands, logs, state and KV, and `--json` prints only JSON in `flash`, `tls` and `ota`. `backup download --out -` refuses `--json`.

  Server: a command to a device with refused firmware answers `firmware_too_old`, `conflict` is no longer marked as safe to retry for MCP clients, a digital `getPinState` updates `gpio_pin_<n>`, mDNS does not announce the addresses of Docker, and the login works on a plain HTTP server without `SECURE_COOKIES=false`. New projects and devices have names of up to 32 characters, which is what a board can store.

- d50e6ed: MCP agents can now do almost everything that the dashboard and the REST API do. New tools: call a script method, check a script, set Home Assistant entities, read the Wi-Fi setup network, manage webhooks and account tokens, revoke a device credential, update the firmware of a whole project, and send a test alert. `devicesdk_update_device` can mute alerts and `devicesdk_device_state` can downsample a history.

  An error thrown by the script reaches the agent as `script_error` with its message, instead of `internal_error`.

  Fixed: seven admin and OTA tools (OTA keys, releases, trust and signing, TLS status, and device OTA status) failed with an output schema error instead of returning their result. `GET /v1/admin/tls` now answers 404 instead of 500 on a server without TLS.

- 39bb6f6: The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

  A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.

- 91f4fec: Panel: a page for each project with live values, charts, buttons, switches and sliders of several devices. Also in the API (`/v1/projects/:projectId/panel`) and in MCP (`devicesdk_get_panel`, `devicesdk_set_panel`).
- 17abce6: The dashboard has a real code editor: syntax highlighting and errors marked on their line as you type (`POST .../script/check`).

  Deploying from the dashboard works again; it was always refused, because it sent no class name and the templates are TypeScript. The server now accepts one JavaScript or TypeScript file that imports `@devicesdk/core`, also through MCP, and picks the exported class when `entrypoint` is missing. The temperature and I2C templates were rewritten for commands that the firmware has.

  A command that `onDeviceConnect` waits for now gets its response at once. Before, the first one took 5 seconds and left the crons stopped until the next connection.

- e279983: Share a project with other accounts of the server. With view access a person sees the devices, values, logs and scripts; with edit access they also deploy, control the devices and change the settings. Only the owner deletes, shares and manages webhooks and device tokens. The dashboard, the API (`/v1/projects/:projectId/members`) and the MCP tools (`devicesdk_share_project`, `devicesdk_list_members`, `devicesdk_remove_member`) all do it.
- 517ec3f: Alerts by value: get a webhook or ntfy message when a value crosses a limit, for example temperature above 30 for 5 minutes, and another when it is back to normal. Add them in the new Alerts tab of a device, with the API or through MCP; the script does not change.
- c23b896: Bound the handshake `limits` and `telemetry` objects to serialized UTF-8 byte budgets (`MAX_HANDSHAKE_LIMITS_BYTES` 1024, `MAX_HANDSHAKE_TELEMETRY_BYTES` 2048), keeping known fields and dropping excess unknown extras instead of rejecting the device. Add a shared `WS_MAX_PAYLOAD_BYTES` (64 KiB) receive cap to the Bun server (`maxPayloadLength`) and `devicesdk dev` (`maxPayload`).
- Updated dependencies [4334ecc]
- Updated dependencies [ef4baa8]
- Updated dependencies [5ea42fe]
- Updated dependencies [b5b54bc]
- Updated dependencies [b83c1d3]
- Updated dependencies [f93166b]
- Updated dependencies [bca661e]
- Updated dependencies [e72a2f1]
- Updated dependencies [15dde7f]
- Updated dependencies [c9d6a53]
- Updated dependencies [bbf8ae3]
- Updated dependencies [7f7995d]
- Updated dependencies [7bd8ce6]
- Updated dependencies [c88ee83]
- Updated dependencies [628aa30]
- Updated dependencies [96e9b6c]
- Updated dependencies [130dc31]
- Updated dependencies [2fb4d19]
- Updated dependencies [17abce6]
- Updated dependencies [6dc0f2f]
- Updated dependencies [4e8023a]
- Updated dependencies [c23b896]
  - @devicesdk/core@2.1.0

## 1.0.0

### Major Changes

- 174984e: Pinned-CA TLS and WSS by default (P4 of plans/017).
  - Server: minimal zero-dependency X.509 builder with active/standby ECDSA
    P-256 CAs, cross-signed standby, rotatable 90-day leaf and SANs from the
    configured hostname/.local/real interface IPs plus loopback (Docker/bridge
    excluded). The listener serves leaf+active CA (the standby/cross stay on disk
    for rotation; the C61 measured ~2 KB more free heap than the 4-cert chain);
    rotation compares the
    in-memory leaf, serializes material generation and falls back to the previous
    leaf if the rebind fails and closes active WS (they reconnect). `Bun.serve`
    listens with TLS; a corrupt trust document or failed CA trust update logs and
    keeps serving, with OTA/ESP32 downloads returning 503; an operator CA can be
    replaced without exceeding the 3 slots. Production requires WSS; plaintext needs the
    explicit `DEVICESDK_ALLOW_PLAINTEXT=1` development flag. `TLS_PINNED_CA_FILE`
    supports an operator CA/proxy. Only `tls/` private files are 0600 and in the
    encrypted backup.
  - Trust/download: active+standby CA DERs enter the signed trust_update (new
    trust_seq for existing P2 data) and USB downloads patch both CA slots. Pico
    downloads reject legacy UF2 images without the CA slots with an actionable
    error (no compatibility path), and markers split across a UF2 payload
    boundary are still found.
  - ESP32: pinned CA PEM from the trust store, `cert_pem`/`cert_len`,
    `skip_cert_common_name_check=false`, public crt bundle removed; no automatic
    `wss`→`ws`; certificate dates ignored (no RTC/SNTP) and no revocation.
  - Pico: Google GTS root removed; two placeholder CA PEMs (with an operator
    pin: operator + server active CA; without: active + standby), hostname/SNI
    kept and plaintext behind `PICO_ALLOW_PLAINTEXT`; legacy/oversized CA errors
    return an actionable 400. Changing `TLS_PINNED_CA_FILE` replaces the old
    operator CA, so installed devices keep their old pin until reflashed.
  - CLI `devicesdk tls status|fingerprint` verifies the chain against the
    presented self-signed CA before any authenticated request, then pins the CA
    fingerprint (not the leaf) in `known_hosts.json`; a leaf rotation keeps the
    pin, a different CA or a leaf-only server is refused. Standby CA confirm keeps
    the P2 error codes and disk errors map to 500.
  - **BREAKING / migration:** firmware now refuses `ws://` on a `host:port`
    unless built with `CONFIG_DEVICESDK_ALLOW_PLAINTEXT`; previously flashed
    LAN devices must be reflashed with the new image and the server CA. Servers
    behind a TLS proxy must set `TLS_ENABLED=0`,
    `DEVICESDK_ALLOW_PLAINTEXT=1`, `TLS_PINNED_CA_FILE` and `TRUST_PROXY=1`.
    `ENV=local` servers without `TLS_ENABLED=1` now require
    `DEVICESDK_ALLOW_PLAINTEXT=1`; sessions/cookies are no longer Secure on
    plaintext. Server backups now include `tls/` and need a passphrase when
    signing keys exist. Old release binaries cannot be attested/signed.
  - Tests: X.509 chain/SAN/openssl verification, host mbedTLS chain and shared
    OTA vectors, three target builds, a real CLI-vs-server TLS e2e (pin, wrong
    CA, leaf rotation), and a C61 wss handshake with the leaf+CA chain, wrong-CA
    refusal and a 20+ minute soak. Heap thresholds are Kconfig per target
    (C61 measured; ESP32/C3 defaults still to measure) and a low-heap device
    degrades to retrying instead of rebooting forever.

### Minor Changes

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

- fee8177: Engine-convergence updates for `devicesdk dev` and package requirements:
  - **Node requirement:** the CLI now declares `engines.node >=22`.
  - **Stricter dev handshake (close 4400):** the dev server now validates the
    simulator/custom-client `device_connected` frame with the same mandatory
    contract as the server and rejects incomplete or mismatched handshakes with
    close code `4400` and the reflash message. Custom dev clients must send
    `protocol`, `firmware_version`, `device_type`, `capabilities` and `limits`
    (for example via `buildDeviceConnectedFrame` from `@devicesdk/core`) on
    connect; frames that only send `capabilities` are no longer accepted.
  - **Dev cron timer cap and floor:** cron timers now use the shared core helper.
    Delays beyond the 32-bit timer ceiling (about 24.8 days) are split into hops
    instead of firing early, and a `nextFireAt` already in the past (or equal to
    now) is floored to a 1 second re-arm instead of spinning at 0 ms.
  - **Replaced socket close:** closing a UI WebSocket that was already replaced
    by a new connection no longer disconnects the active dev engine.

  The obsolete `packages/cli/src/simulator/assets` source symlink was also
  removed; `build` copies assets from `apps/simulation/dist` and fails clearly if
  the simulator has not been built.

- a4a57ea: Add `devicesdk rollback <device> [--version <id>] [--json]`, which activates a
  previously uploaded script version through the existing deploy-version API.
  Without `--version` it returns to the version created before the currently
  deployed one and fails with an actionable hint when there is no earlier
  version; `--json` uses the standard `{ok, command, data/error}` envelope.
  Note: enabling positional options means the root `--version`/`-V` flag must come
  before the subcommand, so `devicesdk deploy --version` no longer prints the CLI
  version - use `devicesdk --version` instead.
- f48c13c: Support secret project environment variables in `devicesdk env`:
  - `devicesdk env set` gains `--secret` (mark every pair in the call secret,
    encrypted at rest) and `--no-secret` (clear the flag). Without either flag,
    new keys are non-secret and existing keys keep their current secret state.
  - `devicesdk env list` shows a `SECRET` column (`yes`/`no`) and `--json`
    exposes `secret` per var alongside `key` and `updatedAt`.
  - `env set --json` now returns `keys` and `secretKeys` from the server response;
    `secretKeys` is `null` when the server omits `secret_keys` (the secret state
    is reported as unknown, not assumed non-secret).
  - `--secret` and `--no-secret` together fail with exit 1 and a JSON error in
    `--json` mode.
  - Values are never printed to stdout, logs or error messages.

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

- fc5a671: OTA client and signed install (P3 of plans/017).
  - Device `ota_begin` over WS (canonical signed manifest, DER ECDSA, key_id in a
    trust slot), HTTPS download of the signed app image with `X-OTA-Nonce`,
    pinned CA and no redirects; streaming SHA-256, exact size, image
    build_seq/anti-downgrade/min_build and `esp_ota_set_boot_partition` only
    after all checks. WS is closed during download; failures leave the running
    image untouched.
  - Config now lives in NVS (seeded by the patched USB image) so unpatched OTA
    images recover Wi-Fi/token/URL/IDs; a single unpatched-image marker lets the
    same binary tell a USB-patched boot from an OTA boot. Trust stays in NVS;
    NVS is unencrypted and needs physical-access protection.
  - `PENDING_VERIFY`: `ota_commit` from the server after a successful handshake
    enables `mark_app_valid_cancel_rollback` and raises the build floor; a
    10-minute timeout **from boot** rolls back, including an image that never
    gets an IP or one that connects but never receives a commit. A panicking
    image is reverted by the bootloader; if the server keeps offering the same
    bad build the device can repeat install/rollback until the offer is stopped.
    OTA attempts expire after 15 minutes, and a dropped download may be retried
    up to five times with the same nonce while the attempt stays active.
  - ESP32 main task stack is 5120 bytes on all targets (enforced by
    `check-sdkconfig.py`) and the heap guard runs before the OTA HTTPS download;
    concurrent `POST /ota` returns 409 `ota_in_progress` and the download route
    enforces the 15-minute attempt TTL (`409 ota_expired`).
  - USB downloads clear the ESP32 unpatched-image marker only for ESP32 images
    (Pico never touches it); a marker-less ESP32 asset is refused with 400
    `firmware_predates_config_marker`. Config NVS seeding/refresh writes the hash
    only when every field committed and rolls back partial writes.
  - Server: signed app image endpoint with nonce/one active attempt, bounded
    download retries, attempt state/results, commit on reconnect, rollback
    detection, rate limit and audit; `POST /ota` sends the offer (`hardware`+confirm, `admin` for build).
  - CLI `devicesdk ota update|status` (`update` is a dry run unless `--yes`); MCP honors the existing dry-run/one-device
    contract. Docs cover 4 MB/no-OTA, USB vs OTA, rollback/no-IP limitation and
    recovery.

- 7402253: OAuth and MCP discovery now require HTTPS (or loopback). The authorization server spec requires TLS, so on plain HTTP to a non-loopback host `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource` (and `/mcp` form), `/oauth/register`, `/oauth/authorize` and `/oauth/token` return an actionable `403 oauth_requires_https` instead of pretending to work; `https:`, a trusted proxy (`TRUST_PROXY=true` with the first `X-Forwarded-Proto` value `https`) and a real loopback socket peer (`localhost`/`127.0.0.0/8`/`::1`, also requiring a loopback first `X-Forwarded-For` when present) are accepted; the `Host` header is never trusted. With `TRUST_PROXY`, a proxy that reports `X-Forwarded-Proto: http` keeps OAuth disabled even if it connects over loopback. A `401` from `/mcp` over plain HTTP now advertises only `Bearer`, without the OAuth `resource_metadata` pointer, so MCP clients fall back to the documented static-token path. There is deliberately no override to force OAuth over insecure HTTP. `devicesdk init` now generates `.mcp.json` with an `Authorization: Bearer ${DEVICESDK_API_TOKEN}` header placeholder for HTTP non-loopback hosts (and keeps the plain OAuth-capable URL for HTTPS and loopback). Docs cover both options, including the reverse-proxy `TRUST_PROXY`/`SECURE_COOKIES` setup. Breaking: MCP clients that relied on OAuth discovery over plain HTTP must switch to a scoped API token or HTTPS.
- f61a788: Make script errors observable: failures in the bundle import, onDeviceConnect,
  onMessage, onCron and inter-device RPC are persisted to `device_logs` (message
  plus up to five path-free stack frames, rate limited to 10 lines per second per
  device with a suppression summary) and the last one is stored on the device as
  `last_error` (`{message, kind, at}`). `GET /v1/.../devices/:deviceId/status`,
  the watcher `status` event, MCP `devicesdk_device_status` / `devicesdk_diagnostics`
  and `devicesdk status` (human and `--json`) now expose it.

### Patch Changes

- ba06c56: Add an offline agent evaluation harness and fix the DX issues it surfaced:
  `devicesdk init --no-git` now actually skips `git init` when passed through
  Commander, `init` gains `--no-install` for offline/CI scaffolding,
  `devicesdk logs --json` help and docs now describe the standard
  `{ ok, command, data }` envelope, and `devicesdk backup create --json` returns
  `passphrase_required` as a structured JSON error with a hint. The CLI also
  propagates the per-command `--json` flag to the global error boundary so
  unhandled command errors emit JSON instead of human stderr when `--json` was
  used without `DEVICESDK_OUTPUT=json`.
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

- 52e9157: CLI reliability fixes:
  - `dev` no longer deletes the shared `.devicesdk` directory on shutdown - only
    its own generated files are removed, so `build`/`deploy`/`flash` state
    survives Ctrl-C. Config discovery matches the other commands (parent
    directories), `--port` is validated, unprivileged bind failures are reported
    separately from "port in use", dev worker crashes restart with bounded backoff,
    startup script errors keep the watcher alive, SIGTERM is handled, and
    generated type files no longer trigger a rebuild loop.
  - `flash`: the ESP32 flow only flashes a board that appears after the wait
    starts (no more flashing an unrelated pre-connected serial device), prints
    targeted permission/"already connected" guidance, and no longer passes the
    removed `--verify` flag to esptool v5. Pico flashing works on Windows
    (removable volumes via PowerShell) and verifies the copy by size.
  - Simulator: `onCron` fires with server-style scheduling (once per matching
    minute, no overlap, missed minutes skipped) and sends after the UI disconnects
    fail with a clear error. `VARS` comes only from an explicit `.dev.vars` file
    next to `devicesdk.ts` (never the shell environment, which carries tokens),
    the worker bundle carries no secrets (`.dev.vars` is sent at runtime), loading more than 100 vars prints a truncation warning, and
    `init` adds `.dev.vars` to the generated `.gitignore`.
  - `logs`: WebSocket handshake timeout (fatal for a one-shot run, a normal
    reconnect in `--tail`), reconnect budget only resets after a connection
    survives 5s (and only once: later failed connects are counted, so `--tail`
    cannot reconnect forever), and `--lines`/`--level` are validated.
  - `init` validates the project id slug, `deploy` checks the script size locally
    and reports per-device failures (non-zero exit on partial failure, while
    still uploading entities for the published devices and reporting their
    versions), `status`
    and `whoami` report the right exit codes, mDNS discovery retransmits queries
    instead of relying on one lossy packet, `inspect` no longer hangs on piped
    EOF during a reboot prompt, and unexpected errors are reported without a raw
    stack trace (unless verbose).
  - `inspect`: prompting after stdin ends (piped input) no longer calls
    `rl.prompt()` on a closed interface (`ERR_USE_AFTER_CLOSE`); a piped reboot
    aborts cleanly, buffered lines after `exit`/`quit` are ignored, and the REPL
    drains its queue before exiting.
  - `flash`: the ESP32 port wait notices an unplug/replug of the same device node
    while it waits; Pico treats a file already consumed by the bootloader
    (`ENOENT` after `copyFile` resolved) as success.

- 6b8926a: Fix the issue URL printed by `devicesdk dev` when it crashes: it pointed at
  `device-sdk/devicekit` instead of `device-sdk/devicesdk`.
- 91b2d90: Add a complete CLI command index to the docs, including `env`, `ota` and `tls`
  pages and a test that keeps the docs table in sync with every command and
  subcommand in the CLI entrypoint.
- 291b1f8: Allow `devicesdk build`, `devicesdk test` and `devicesdk dev` to accept the
  scaffold `YOUR_WIFI_*` placeholders so a freshly created project can be built
  and tested offline before real WiFi credentials are filled in. `deploy` and
  `flash` still reject the placeholders.
- 6a756b5: Request robustness for the CLI:
  - Every API request now has a timeout (60s by default, 300s for script
    uploads) instead of hanging forever on a stalled server. A command's own
    abort signal is composed with the timeout instead of replacing it, so both
    are honored on every supported Node version.
  - The credentials file is written atomically (temp file + rename) with `0600`
    permissions, and a corrupt file produces a clear re-login message instead of
    a silent "not logged in".
  - `login` polls the device-code flow using the server's `expires_in` and
    `interval` (bounded) and retries transient failures instead of aborting with
    a stack trace; a denied request is reported as denied.
  - Token refresh treats only `401` as session expiry, so rate limits and other
    server errors are surfaced instead of silently logging the user out.
  - `logout` removes a corrupt credentials file instead of exiting on it, the
    temporary credentials file is pid-suffixed (no concurrent-clobber), and a
    `429` from the login poll endpoint is treated as transient.

- 2c46db3: Update the Claude Code plugin's `devicesdk-cli` skill to document
  `devicesdk backup` and every top-level CLI command, and add a test that keeps
  the skill in sync with `packages/cli/src/index.ts`.
- da29404: Document that `devicesdk test` and MCP `devicesdk_simulate` run on the shared device engine (same command, cron, KV, console and RPC semantics as the server). Add a CLI isolated-runner test that exercises engine command validation, fire-and-forget commands, `persistLog` and `emitState`.
- 2b640e6: Update CLI help text and generated `AGENTS.md` guidance for signed OTA, pinned-CA
  TLS and backups, and document the F6 surfaces (OTA signing/trust, TLS CA pinning,
  backup encryption, MCP tools) across the docs and Claude Code plugin skills.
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

- 84a12d3: Align the generated project AGENTS.md and the agent-facing docs with the real
  24-tool MCP catalog: per-tool scopes, `confirm`/`dry_run`, diagnostics, prompts
  and `devicesdk://` resources, the structured error envelope, and the OpenCode V2
  `mcp.servers` shape. A CLI test now fails if the generated AGENTS.md cites a tool
  that does not exist in the server catalog.
- b6aa8f7: MCP: bind `confirm` execution to the `dry_run` plan (plans/025).
  - Plans now return an opaque single-use `plan_token` (5 minute expiry) bound
    to the authenticated user and credential, the tool name, a canonical hash of
    the action arguments, and a hash of the relevant state preconditions read at
    planning time (device snapshot, version entries, project/device content, and
    compact OTA/backup state: only fields that can change the action, not live
    progress or unrelated growing lists).
  - A gated `confirm: true` now requires that `plan_token`; the token is consumed
    atomically before the REST call (local upload/batch validation runs first).
    Replays, parallel confirms, expired tokens, tokens from another
    user/credential/tool, changed arguments and changed state are refused with
    structured `plan_token_required`, `plan_token_invalid`,
    `plan_token_expired`, `plan_token_used`, `plan_mismatch` and
    `plan_state_changed` errors.
  - **Behaviour change:** clients that previously called a gated `confirm: true`
    directly (disruptive command, deploy, delete, rotation, backup/OTA admin
    action, or upload/deploy while the device is connected/unknown) now receive
    `plan_token_required`. Call `dry_run: true` first, show the plan, then repeat
    the same arguments with `confirm: true` and the returned `plan_token`.
    Non-disruptive `send_command` and known-offline upload/deploy with
    `confirm: true` keep their previous behaviour and need no token. The REST API
    is unchanged.
  - Docs (`mcp.md`), error pages, MCP instructions, prompts, output schemas and
    `devicesdk init`'s generated `AGENTS.md` describe the plan-token flow.

- e7eb9c7: OAuth hardening: authorization codes are consumed atomically after every validation passes, so concurrent exchanges yield exactly one token and a failed attempt does not burn the code. Dynamic client registration now allowlists redirect URIs (https any host, http on loopback/private-LAN/.local, native-app schemes) and rejects scriptable and non-navigational schemes plus userinfo, with bounded list count and URI length; the same policy is re-checked at authorization time. The consent page shows the client id and the redirect destination. The CLI approval page only renders after the verification code is typed and submitted, and the login prompt now asks the user to enter that code in the browser.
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

- Updated dependencies [3fd0f92]
- Updated dependencies [16d48a3]
- Updated dependencies [fee8177]
- Updated dependencies [e95d153]
- Updated dependencies [0743251]
- Updated dependencies [146764d]
- Updated dependencies [cd4f14d]
- Updated dependencies [756bba5]
- Updated dependencies [d4636bb]
- Updated dependencies [8c4fcd9]
- Updated dependencies [70aa974]
- Updated dependencies [c10e8b8]
- Updated dependencies [aeeab17]
- Updated dependencies [3fea3d8]
- Updated dependencies [baa4741]
- Updated dependencies [4078b15]
- Updated dependencies [d3f21b0]
- Updated dependencies [554c74f]
- Updated dependencies [18ce92a]
  - @devicesdk/core@2.0.0

## 0.10.0

### Minor Changes

- eefbd27: Add a shared `DeviceType` union and firmware/device-type reporting to `devicesdk status`: the status table now shows the FIRMWARE column (firmware version and device type reported by the device) and JSON output gains `firmwareVersion` / `deviceType`.

### Patch Changes

- 41c0892: `devicesdk logs` now renders console messages in human-readable form instead of showing the raw JSON array (e.g. `["hello",42]` becomes `hello 42`), matching the dashboard and docker logs output.
- Updated dependencies [eefbd27]
  - @devicesdk/core@1.6.0

## 0.9.0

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

## 0.8.1

### Patch Changes

- 99ed8dc: Remove the legacy `docs/public/` directory and the `apps/website` `/docs/` mount. Documentation now lives exclusively in `apps/docs` and is served from `https://docs.devicesdk.com`. The marketing site redirects all `/docs/*` URLs to the new subdomain with the path preserved, and the API reference stays on the main site at `/api/`. The server docs FTS index, README, and hardcoded docs links across the codebase are updated to point to the new docs location.
- Updated dependencies [99ed8dc]
  - @devicesdk/core@1.4.6

## 0.8.0

### Minor Changes

- 47a0a95: Add a stateless Streamable-HTTP MCP server bundled into `@devicesdk/server` at `/mcp` - 15 tools covering projects, devices, env vars, script versions, commands, and offline docs search, authenticated via OAuth 2.1 (PKCE + dynamic client registration) or existing API tokens. Every tool re-enters the REST API in-process so behavior always matches the server's own version.

  This replaces the standalone `@devicesdk/mcp` npm package, which is removed - `devicesdk init` now scaffolds `.mcp.json` pointing at the server's own `/mcp` endpoint instead of `npx @devicesdk/mcp`. The docs site's MCP page is rewritten to match.

  `GET /v1/projects/:projectId/devices/:deviceId/logs` is un-deprecated: it was a permanent 410 in the Cloudflare era to protect a Durable Object rows-read quota that no longer exists on the self-hosted SQLite server, so it now returns a real cursor-paginated page of persisted logs. This is what makes `devicesdk_device_logs` a working MCP tool instead of a stub. The watcher WebSocket (`/watch?backfillLimit=N`) remains the dashboard's live-tailing path and is unchanged.

## 0.7.2

### Patch Changes

- ee33066: Fix: the CLI no longer loses the stored server host (`--host`) when it
  auto-refreshes an expired access token. Previously, commands run more than ~24h
  after login would fall back to mDNS discovery and fail on networks without mDNS.

## 0.7.1

### Patch Changes

- 2905d82: docs: recommend `devicesdk login` without `--host` as the default path

  The CLI already auto-discovers the server over mDNS, so `--host` is only needed
  when mDNS is unavailable (some corporate/VPN networks), when using a custom
  `MDNS_HOSTNAME`, or when the CLI runs on the same machine as the server. Updated
  README, quickstart, CLI login reference, MCP docs, troubleshooting guide, error
  reference, examples, and agent skills manifest to reflect this.

- 79dcc96: Update all GitHub repo and Docker image references from `device-sdk/devicesdk-monorepo` to `device-sdk/devicesdk` following the GitHub repository rename.
- Updated dependencies [79dcc96]
  - @devicesdk/core@1.4.5

## 0.7.0

### Minor Changes

- 0ec78d4: Add mDNS discovery fallback when the CLI has no configured server URL.

  If `DEVICESDK_API_URL`, `--host`, and stored credentials are all absent, the CLI
  multicasts an mDNS A-record query for `<DEVICESDK_MDNS_HOSTNAME>.local` (default
  `devicesdk.local`) and uses the first response as `http://<ip>:8080`. The
  hostname and port can be overridden with `DEVICESDK_MDNS_HOSTNAME` and
  `DEVICESDK_MDNS_PORT`. Covered by unit tests for the wire codec and the
  discovery timeout/success paths.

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

- Updated dependencies [e299282]
  - @devicesdk/core@1.4.4

## 0.6.0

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

- f724c46: Migrate CLAUDE.md and `.claude/skills/` to `AGENTS.md` and OpenCode-compatible `.opencode/skills/` and `.opencode/commands/`. `devicesdk init` now scaffolds `AGENTS.md` only (no longer `CLAUDE.md`), and MCP docs mention OpenCode alongside Claude and Cursor. Also hardens CI: dashboard E2E tests retry once in CI, pnpm install is retried after clearing the store, release builds have Bun available, and firmware rolling releases recreate immutable releases.
- 3a72934: Self-host release readiness pass
  - Added `KNOWN_NOT_ISSUES.md` documenting the npm Trusted Publishers release setup.
  - Fixed dashboard token snippet and redirect allow-list for custom self-hosted origins.
  - Added `apps/server/.env.example` and a `TRUST_PROXY` setting so rate limiting safely handles reverse proxies.
  - Removed stale cloud-era wording from `@devicesdk/core`, the CLI `init` template, and `examples/AGENTS.md`.
  - Corrected OTA firmware claims in docs until the feature ships.
  - Updated `TROUBLESHOOT.md` to reference self-hosted dashboard URLs and generic proxy/CDN guidance.
  - Added `data/` directories to `.gitignore`, pinned the Bun version in `Dockerfile` to `1.3.14`, and renamed `durableObjectStub.ts` to `deviceHandle.ts`.
  - Documented the intentionally skipped migration `0003` in `apps/server/migrations/README.md`.

- Updated dependencies [874cd73]
- Updated dependencies [3a72934]
- Updated dependencies [6d0a71b]
  - @devicesdk/core@1.4.3

## 0.5.2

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

- Updated dependencies [0334095]
  - @devicesdk/core@1.4.2

## 0.5.1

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

- Updated dependencies [660920d]
- Updated dependencies [7e66d0f]
  - @devicesdk/core@1.4.1

## 0.5.0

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

### Patch Changes

- Updated dependencies [d03b5ae]
  - @devicesdk/core@1.4.0

## 0.4.0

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

### Patch Changes

- 394d469: UX fixes batched from a new-user trial - eight small papercuts, one PR:
  - **@devicesdk/cli**: `loadConfig` / `getConfigDir` now walk up parent directories to find `devicesdk.ts`, so `deploy`, `dev`, `flash`, `logs`, `status`, `inspect`, and `env` work from any subdirectory of a project. `--config` and `DEVICESDK_CONFIG` still short-circuit the walk.
  - **@devicesdk/cli**: `devicesdk logs` accepts optional positionals - both default from `devicesdk.ts`. With one positional it's treated as the device slug (project comes from config); with two, it's `[project] [device]` as before. Multi-device projects without a positional get a friendly "pass one as positional" error listing the available device slugs.
  - **@devicesdk/cli**: 4xx response bodies are no longer dumped to stderr on every API error. Auth-revoked sessions now print one line - `Session expired - run \`devicesdk login\`.`- instead of`Response body (401): { ... }`followed by paragraph-long advice. Run with`--verbose`to keep the raw dump for debugging. The`downloadDeviceFirmware`path picks up the same treatment, so`flash` is quieter on auth/server errors.
  - **@devicesdk/cli**: `flash` permission-denied error mentions the Arch Linux `uucp` group (not just Debian's `dialout`) and links to the docs page that ships a persistent `99-devicesdk-serial.rules` snippet.
  - **@devicesdk/api**: the device runtime no longer prepends `[<projectId>:<deviceId>]` to every `console.log/info/warn/error/debug` call. Persisted log entries were already prefix-free; this drops the redundant tag from Wrangler tail / runtime stdout. Devices already carry their identity via the watcher URL.
  - **@devicesdk/simulation**: when the local dev server restarts after a file edit, the simulator UI now auto-reconnects with exponential backoff (1 s → 30 s) and shows a "Local server restarted - reconnecting…" banner instead of silently going dead until the user refreshes the browser.
  - **@devicesdk/website**: new `concepts/identifiers` page explains project slug vs device slug vs the underlying UUIDs in one place. The CLI reference index now points at it. The `flash` page documents serial-port permissions for both Debian-style (`dialout`) and Arch (`uucp`) systems, ships a copy-pasteable `99-devicesdk-serial.rules` udev snippet for CP210x / CH340 / FTDI bridges, and adds a "Verify connectivity" subsection pointing at `devicesdk status` after the LED sequence. The pin-read example on the first-device page is now a complete copy-pasteable snippet showing how to discriminate digital vs analog reads.

- Updated dependencies [71aedb1]
  - @devicesdk/core@1.3.0

## 0.3.1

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

- Updated dependencies [fd6e829]
  - @devicesdk/core@1.2.1

## 0.3.0

### Minor Changes

- e53d79f: Add ESP32-C3 as a supported device type.
  - Firmware: new `sdkconfig.defaults.esp32c3` (WS2812 on GPIO 8); `Kconfig.projbuild` defaults addressable LED on for the C3 target; `hal.c` branches on `SOC_RMT_SUPPORTED` and uses the RMT backend for led_strip on C3 (C61 keeps the SPI backend).
  - Build & CI: `firmware/esp32/package.json` `build:all` + `publish` now emit and upload `esp32c3-client.bin`. The `firmware-esp32` GitHub workflow is converted to a target matrix (`esp32`, `esp32c61`, `esp32c3`) with per-target R2 uploads on main.
  - API: `POST /v1/projects/:p/devices/:d/firmware` accepts `device_type: "esp32c3"`. The ESP branch now uses `startsWith("esp32")` to route any ESP variant to `<target>-client.bin`.
  - CLI: `DeviceType` gains `"esp32c3"`; `isEsp32DeviceType` simplified to `startsWith("esp32")`; `getEsp32ChipName` returns `"esp32c3"` for the new target, and `devicesdk flash` routes C3 devices to `flashESP32` with `--chip esp32c3`. Tests cover the new device type in `config.test.ts` and `flash.test.ts`.

### Patch Changes

- Updated dependencies [e53d79f]
  - @devicesdk/core@1.2.0

## 0.2.2

### Patch Changes

- 23b8924: - Fix `devicesdk init` template: declare `@devicesdk/core` as a runtime dep of the CLI so resolved versions reflect the installed package (was hardcoded `^0.0.1`); install with the package manager that invoked the CLI (pnpm, yarn, npm, or bun) via `npm_config_user_agent` detection.
  - Expose `./package.json` in `@devicesdk/core` package exports so version lookups via `createRequire` / `require.resolve` work under Node's `exports`-enforced resolution.
  - Return a 500 JSON error when UF2 firmware validation fails after patching, instead of a 200 response with an `X-Firmware-Validation: failed` header that most clients would ignore.
  - Add a safety comment in the device Durable Object explaining the in-memory `logWatchers` cleanup behavior across hibernation.
- 7900434: - Extract duplicate project+device lookup into `foundation/projectDeviceResolve.ts`, used by `getDevice`, `updateDevice`, `deleteDevice`, `sendCommand`, and `watchDevice`.
  - Centralize dashboard API host in `config/apiHost.ts` with a `VITE_API_HOST` env override; four call sites now read from one source.
  - Add `DEVICESDK_SIMULATOR_ASSETS_PATH` env override for `devicesdk dev` when the packaged simulator assets are unavailable.
  - Introduce canonical CLI exit code constants (`packages/cli/src/exitCodes.ts`) and document them in `docs/cli/_index.md`. All 48 `process.exit()` call sites now use named constants.
  - Remove order-dependent 403-retry pattern in `limits.test.ts` by resetting the free user's projects in `beforeEach`.
  - Deduplicate firmware base64 primitives into a shared header-only `firmware/common/base64_core.h` used by both the ESP32 (C) and Pico (C++) implementations.
  - Delete the orphaned `firmware/pico/lib/lwip_ws/ws_client.c` stub (the real implementation lives in `ws_client.cpp`).
- b84d2cc: - Add usage examples (`.addHelpText("after", ...)`) to every `devicesdk` subcommand - `login`, `logout`, `whoami`, `init`, `dev`, `build`, `deploy`, `logs`, `flash`, `status`, `inspect`, `env set`/`list`/`unset`. Discoverable via `--help`.
  - Import `HaEntityDeclaration` type from `@devicesdk/core` in `config.ts` instead of redeclaring it. The local Zod schema stays in the CLI (core has no runtime deps), but its inferred shape is now type-asserted against the core interface to catch drift.
  - Remove `"dependsOn": ["^build"]` from the `lint` Turbo task - linting does not need built upstream artifacts, so this lets `pnpm lint` run in parallel with (and independently of) `pnpm build`.
- 916fcd1: - Fix `devicesdk dev` crashing on startup with `ReferenceError: DurableObject is not defined`. The simulator's `deviceBridge.ts` had only a type-only `declare class DurableObject` and no runtime import, so workerd couldn't find the class and the user's script never loaded. Now imports `DurableObject` from `cloudflare:workers`.
- Updated dependencies [23b8924]
  - @devicesdk/core@1.1.2

## 0.2.1

### Patch Changes

- 618636f: Add error handling for DO RPC calls, R2 operations, and script validation; fix npm package metadata and README
- 6ba99ed: Security and quality improvements for public launch: 401 session handling, logout error handling, UF2 validation surfacing, redirect URL validation consolidation, security headers, privacy policy, terms of service, CLI version fix, and core README update.

## 0.2.0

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

- 5d8f9da: Add offset-based pagination to ListProjects, ListDevices, and ListApiTokens endpoints. Response format changes from a flat array to `{ items: [...], page: number, per_page: number, has_more: boolean }`. Both the dashboard and CLI auto-paginate to fetch all pages transparently.
- 8c397df: Add `devicesdk status` command that shows live connection state, script version, and last-seen time for all devices in a project. Queries the Durable Object WebSocket state directly for real-time connection status.
- 9ab6698: Add hardware peripheral support: SPI, UART, watchdog timer, on-die temperature sensor, I2C batch write (ESP32), and PIO WS2812 addressable LEDs (Pico). Includes full-stack implementation across firmware, core types, device sender, API, CLI inspect REPL, and simulator.
- 00991a8: Add Home Assistant integration support across the stack:
  - **Generic watch WebSocket** (`GET /v1/projects/:projectId/devices/:deviceId/watch`) delivers real-time `status`, `log`, and structured `state` events over a single hibernation-friendly connection. Replaces the legacy SSE log stream as the canonical real-time primitive. The dashboard now uses this endpoint.
  - **`emitState(entityId, value)` SDK method** on `DeviceSenderInterface` lets device scripts publish structured telemetry to watchers (custom sensors, I2C readings, derived values).
  - **Auto-emitted state events** for built-in hardware messages: `gpio_state_changed`, `pin_state_update`, and `temperature_result` are broadcast as structured `state` events without requiring `emitState` calls.
  - **`HaEntityDeclaration` types** in `@devicesdk/core` for declaring Home Assistant entities.
  - **`ha.entities` config key** in `devicesdk.ts` - the CLI's `deploy` command uploads these declarations to the new `GET/PUT /entities` endpoints after a successful script push.

- 59cb75a: Add `devicesdk inspect <device-id>` interactive hardware inspection CLI command. Opens a REPL for exploring device hardware (GPIO read/write, ADC, PWM, I2C scan/configure/read/write, input monitoring, reboot) without writing a device script. Backed by a new `POST /v1/projects/:projectId/devices/:deviceId/command` API endpoint.
- 1c28cba: Add project-scoped environment variables for device scripts.

  Device scripts can now access secrets via `this.env.VARS.get("KEY")` without hardcoding them in source code. Variables are managed per-project with CLI commands (`devicesdk env set KEY=VALUE`, `env list`, `env unset KEY`) and stored securely outside of device scripts.

### Patch Changes

- 0006ef0: Add `devicesdk logs <project-id> <device-id>` command for viewing and streaming device logs. Supports `--tail`/`-f` for real-time tailing with cursor-based polling, `--level` for severity filtering, and `--lines` to control the initial batch size.
- 5012c53: Add unit tests for the credentials module covering loadCredentials, saveCredentials, deleteCredentials, getToken (including token refresh and expiry), and requireAuth
- 77935f2: Add unit tests for the deploy command covering single-device upload, batch upload, project auto-creation, dry run, message option, and error handling paths.
- 3998ff1: Add test coverage for esp32c61 device type in config validation and flash command
- 14d569d: Add unit tests for generateDeviceTypes in the build command
- 06fb0a4: Add unit tests for the init command
- 0380536: Add unit tests for the login command
- efcf060: Add unit tests for the getConfigDir utility function
- d13518c: Add unit tests for the whoami and logout commands

## 0.1.0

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

### Patch Changes

- bc3493a: Add device logging pipeline: console.log/info/warn/error/debug in user device scripts are automatically captured, persisted to per-device storage, served via GET /v1/.../logs endpoint, and displayed in dashboard Logs tab.

  Breaking: removed `LoggerInterface` and `LOGGER` from `UserWorkerEnv` in `@devicesdk/core`. Use `console.log`/`console.info`/etc. instead of `this.env.LOGGER.info()` - logging is now handled transparently via console override.

- bfa6d9c: Fix stale config test that expected a file path to be valid for the `entrypoint` field after the class-name regex was added
