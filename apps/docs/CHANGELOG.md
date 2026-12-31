# @devicesdk/docs

## 0.4.0

### Minor Changes

- 01535a9: Gallery of 26 ready-made automations (lights, climate, garden, doors and security, energy and appliances). Each has parts, the wiring for every supported board and a tested script. In the dashboard, **Gallery** installs one on a new or existing device with its alerts, Home Assistant entities and panel cards, and the script editor uses them as templates. The API has them in `GET /v1/examples`, MCP in `devicesdk_list_examples` and `devicesdk_get_example`.
- b81eca8: A new look for the documentation, the same as the dashboard's: a home page with cards for each topic, a shorter side menu, code blocks in the colours of the script editor, and new preview images for shared links.
- e72a2f1: The documentation was reviewed page by page against the code: shorter, in plainer words, with corrected examples, and easier to read for AI agents. `llms.txt` starts with notes for agents. `devicesdk_docs_search` also looks at the description of each page, and shows at most two sections of one page before the other pages. The example `docker-compose.yml` uses host networking, so that boards find the server.
- 02444bf: Home Assistant integration: DeviceSDK devices appear in Home Assistant as sensors, binary sensors, switches and lights, and the `devicesdk.call_method` action runs a script method.

  A client that opens the watch WebSocket now also gets the last pin and temperature readings, instead of waiting for the next change.

- d50e6ed: MCP agents can now do almost everything that the dashboard and the REST API do. New tools: call a script method, check a script, set Home Assistant entities, read the Wi-Fi setup network, manage webhooks and account tokens, revoke a device credential, update the firmware of a whole project, and send a test alert. `devicesdk_update_device` can mute alerts and `devicesdk_device_state` can downsample a history.

  An error thrown by the script reaches the agent as `script_error` with its message, instead of `internal_error`.

  Fixed: seven admin and OTA tools (OTA keys, releases, trust and signing, TLS status, and device OTA status) failed with an output schema error instead of returning their result. `GET /v1/admin/tls` now answers 404 instead of 500 on a server without TLS.

- 17abce6: The dashboard has a real code editor: syntax highlighting and errors marked on their line as you type (`POST .../script/check`).

  Deploying from the dashboard works again; it was always refused, because it sent no class name and the templates are TypeScript. The server now accepts one JavaScript or TypeScript file that imports `@devicesdk/core`, also through MCP, and picks the exported class when `entrypoint` is missing. The temperature and I2C templates were rewritten for commands that the firmware has.

  A command that `onDeviceConnect` waits for now gets its response at once. Before, the first one took 5 seconds and left the crons stopped until the next connection.

- 6dc0f2f: Automations with several boards in the gallery: a wireless light switch, a heater with the sensor in another room, more leak sensors for one valve, and a good night button. The dashboard asks which device does each part; the API and MCP take it in `links`. Scenarios of `devicesdk test` and `devicesdk_simulate` have pretend `devices`, and check or return the `calls` to them.

### Patch Changes

- 4334ecc: Alerts by value can be in `devicesdk.ts`: add `alerts` to a device, and `devicesdk deploy` sends them with the script. They belong to the version, so a rollback brings back the earlier ones. Alerts from the dashboard, the API and MCP stay as they are. The script upload of the API and of MCP has the same `alerts` field, and the **Alerts** page shows which ones come from code.
- c7635d3: Automatic rollback: when a new script version fails in its first minute (it does not load, `onDeviceConnect` throws, it blocks its thread, or it throws three times), the server goes back to the last version that worked, restarts the device and sends an alert. `devicesdk status`, the dashboard and MCP say which version failed and why. Turn it off per device with `auto_rollback`.
- 76e42ce: Only the owner of the server, its oldest account, can create, list and download backups. Before, every account could download one, with the data of all accounts. Other accounts now get `403 server_owner_only`, and the dashboard does not show them the backup card.
- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- b5b54bc: Crons can run in local time: prefix an expression with `CRON_TZ=<IANA zone>`, e.g. `CRON_TZ=Europe/Lisbon 0 8 * * *`. Daylight saving changes are handled; expressions without the prefix stay in UTC.
- 41affb3: Daily backups: the server creates one encrypted backup a day and keeps the last 7, with optional copies to another folder (`BACKUP_COPY_DIR`) or an S3-compatible bucket (`BACKUP_S3_*`). A failure is tried again every hour and sends an alert. `devicesdk backup run` and the MCP tool `devicesdk_backup_run` run it now, and `backup list` shows its state.

  Fix: `bun run restore --force` works again on a server that has signing keys, which every server creates. It was refused with `passphrase_required`.

- f165b5b: A new look for the dashboard: a side menu with a page for each part of a project or device, each with its own address, a light and a dark theme that you can choose, and a layout for phones. The settings page shows the state of the daily backup and can run one. The project list in the API now has the name, the description and the number of devices of each project.
- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- f93166b: Call device script methods from outside: `POST /v1/projects/:project/devices/:device/call/:method` and `devicesdk call` run a public method and return its value, and `devicesdk webhook create|list|delete` manages signed webhook URLs that do the same for third parties without an API token. A method call to an offline device now runs the currently deployed script version.
- b6365c4: Add opt-in alerts: the server sends a webhook (optionally HMAC-signed) and/or an ntfy notification when a device stays offline, comes back online or its script fails. Configure with `ALERT_WEBHOOK_URL` / `ALERT_NTFY_URL`, tune with `ALERT_OFFLINE_DELAY_SECONDS` and `ALERT_ERROR_COOLDOWN_SECONDS`, check with `POST /v1/admin/alerts/test`, and mute a device from its Settings tab or with `alerts_muted` on the device update endpoint. A device that loses power is now marked offline within 60 seconds instead of 120.
- bca661e: More control from the dashboard, the API and MCP: a Control tab with a button for each public method of the script and the webhooks of the device, and KV entries that you can add, edit and delete.
- 15dde7f: Support for the ESP32-S3: set `deviceType: "esp32s3"`, flash it with `devicesdk flash` or from the dashboard, and update it over the network. It was tested in an emulator, not yet on a real board.
- df38ced: Clarify in the agent evaluations guide, README and generated Markdown report that the fixture precondition total is a sum of per-scenario fixture steps (`preconditions.fixture.length`), not the number of distinct human actions.
- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- 7d559ed: The CLI finds servers on your network with any name and port, and connects with HTTPS when they use it. The server announces itself as the service `_devicesdk._tcp` (DNS-SD). If there are several servers and none is called `devicesdk`, the CLI lists them and asks you to choose. The dashboard and the docs have the new logo.
- bbf8ae3: Home Assistant `number` entities: declare one with a `method` and, if you want, `min`, `max` and `step`, and Home Assistant sends the value to that method of the script.
- 7f7995d: Add ready-made I2C sensor drivers to `@devicesdk/core/i2c`: BME280/BMP280, SHT3x, BH1750, ADS1115 and INA219, plus the `I2cSensor` base class for your own and hex byte helpers (`toHexBytes`, `parseHexBytes`, ...).
- 7bd8ce6: Displays: `SSD1306` turns off pixels that were lit in an earlier command, and `NextionDisplay` sets colors, reads numbers and texts with `get`, and reports the errors of the panel. `setNumber` now refuses decimals, which the panel never accepted.

  CLI: `deploy --device` creates a new device, the smoke report of `test` has the commands, logs, state and KV, and `--json` prints only JSON in `flash`, `tls` and `ota`. `backup download --out -` refuses `--json`.

  Server: a command to a device with refused firmware answers `firmware_too_old`, `conflict` is no longer marked as safe to retry for MCP clients, a digital `getPinState` updates `gpio_pin_<n>`, mDNS does not announce the addresses of Docker, and the login works on a plain HTTP server without `SECURE_COOKIES=false`. New projects and devices have names of up to 32 characters, which is what a board can store.

- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- ac3d363: Report ignored `confirm` and ignored `plan_token` controls on MCP write calls where confirmation is not a gate (non-disruptive `send_command`, known-offline `upload_script`/`deploy_version`): the executed `result` gains an optional additive `notices` array (`confirm_ignored`, `plan_token_ignored`) and never echoes the token. Output schemas, the legacy tools/list snapshot, MCP docs and plan 025 are updated.
- 628aa30: Read and write Modbus RTU devices, such as energy meters, industrial sensors and relay boards, with `ModbusRtu` from `@devicesdk/core/modbus` and an RS485 module on a UART port. No new firmware is needed.
- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 2fb4d19: The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

  `devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.

- 7f53556: Update device firmware from the dashboard: the new Firmware tab of a project shows what each device runs and updates one device or all of them. `devicesdk ota status` and `ota update` accept a project without a device, and `ota sign` only needs the target.

  OTA signing now works in the Docker image: the server checks the GitHub build attestation itself instead of calling `gh`.

- 39bb6f6: The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

  A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.

- 91f4fec: Panel: a page for each project with live values, charts, buttons, switches and sliders of several devices. Also in the API (`/v1/projects/:projectId/panel`) and in MCP (`devicesdk_get_panel`, `devicesdk_set_panel`).
- e6d1f61: Each device script runs in its own thread. A script that loops forever or calls `process.exit()` no longer stops the server and the other devices: after 10 seconds (`SCRIPT_BLOCK_TIMEOUT_MS`) it is stopped, the error goes to the device log and the script starts again. Commands from the dashboard, the API and MCP keep reaching the device while its script is blocked.

  Also fixed: a new version now replaces an `onDeviceConnect` that never ends, and a rejected promise that nobody awaits reaches the device log.

  Arguments and results of calls between devices are now copied, so they cannot contain functions, and scripts of different devices no longer share global variables.

- e279983: Share a project with other accounts of the server. With view access a person sees the devices, values, logs and scripts; with edit access they also deploy, control the devices and change the settings. Only the owner deletes, shares and manages webhooks and device tokens. The dashboard, the API (`/v1/projects/:projectId/members`) and the MCP tools (`devicesdk_share_project`, `devicesdk_list_members`, `devicesdk_remove_member`) all do it.
- 20457a2: Only the owner of the server, its oldest account, can export the standby keys, with `devicesdk ota export-standby` and `devicesdk tls export-standby`. Other accounts get `403 server_owner_only`. Every account can still sign firmware releases, to update its devices.
- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

- 517ec3f: Alerts by value: get a webhook or ntfy message when a value crosses a limit, for example temperature above 30 for 5 minutes, and another when it is back to normal. Add them in the new Alerts tab of a device, with the API or through MCP; the script does not change.
- c15655d: Flash devices from the dashboard. ESP32 boards are written straight from Chrome or Edge over USB, with the chip detected automatically; Pico boards get a ready-to-copy UF2 file.
- a5f6ff2: Change an ESP32's Wi-Fi from a phone. A device that can't join its network opens its own WPA2 network with a setup page for the Wi-Fi and server address. The dashboard's **Change Wi-Fi** button and `devicesdk wifi <device>` show its name and password. Leave the Wi-Fi name empty when flashing from the dashboard to set it up later.

  ESP32 boards can now join open Wi-Fi networks, and `devicesdk flash --host https://...` no longer writes the `https://` into the device, which kept it from connecting.

- afeeac8: A device that loses its Wi-Fi for five minutes opens its setup network by itself, without a restart. Use it to enter the new Wi-Fi after you change your router. If the old Wi-Fi comes back, the device closes its network and connects again.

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

- e4f1ae1: Migrate the bundled `/mcp` server to `@modelcontextprotocol/server` 2.x and
  serve MCP protocol 2026-07-28 next to 2025-era clients (plans/024, F5.2):
  - `createMcpHandler` now serves modern 2026-07-28 requests (`server/discover`,
    per-request `_meta` envelope, `MCP-Protocol-Version`, `Mcp-Method`/`Mcp-Name`
    headers, `resultType`, cache hints) and, by default, the existing stateless
    2025-era fallback from the same per-request tool/resource/prompt factory.
    Tool names, scopes, input/output schemas, annotations, rate limits,
    Bearer/OAuth auth and GET/DELETE `405` are unchanged.
  - New `MCP_LEGACY_CLIENTS=stateless|reject` (default `stateless`): `reject`
    makes `/mcp` modern-only and refuses legacy `initialize`/envelope-less
    requests with HTTP 400 and `-32022` naming the supported version.
  - `/mcp` validates `Host` and `Origin` (DNS-rebinding/cross-origin guard) in
    both eras. The startup allowlist covers loopback, `<MDNS_HOSTNAME>.local`,
    the OS hostname, local interface addresses, the `PUBLIC_URL` hostname and
    `MCP_ALLOWED_HOSTS`; literal IP Hosts are accepted. Bearer-authenticated
    requests on unlisted Hosts are accepted with a one-time hostname-only
    warning; cookie/session auth stays strict; a present Origin must be
    allowlisted or match Host.
  - `/mcp` request bodies are capped at 16 MiB (declared `Content-Length` over
    the cap gets an early `413`; streamed bodies are cut at the cap), and legacy
    SSE-to-JSON response buffering is capped at 8 MiB.
  - Replaced `@modelcontextprotocol/sdk` + `@hono/mcp` with
    `@modelcontextprotocol/server` 2.6.0; legacy POSTs still answer with single
    JSON bodies (SSE fallback output is converted) and all tools' real-response
    output-schema validation now runs in both legacy and modern eras. A legacy
    `initialize`/`tools/list` equivalence test compares against an `origin/main`
    snapshot.
  - Docs updated for protocol versions, legacy posture, Host/Origin policy,
    `PUBLIC_URL`, body limits and the new environment variables.

  > **Behaviour change:** `/mcp` now validates `Host` and `Origin` in all eras.
  > Cookie/session-authenticated requests must use an allowlisted Host (403
  > otherwise); Bearer token/OAuth/CLI requests on unlisted Hosts are accepted
  > with a one-time hostname-only warning; a present Origin must be allowlisted
  > or match Host. Configure `PUBLIC_URL` and/or `MCP_ALLOWED_HOSTS` for custom
  > proxy/DNS hostnames. Request bodies over 16 MiB now receive HTTP 413.

### Patch Changes

- a2b8341: Add the DeviceSDK Claude Code plugin and marketplace: seven end-user skills, a
  `device-doctor` agent, and a safe MCP configuration that prompts for the server
  URL and an optional scoped API token. Agent skills now live in the plugin and
  are mirrored into the agentskills.io manifest at build time. Add "Claude Code
  plugin" and "Agent setup" docs, `SoftwareApplication` and `FAQPage` structured
  data, and refresh the llms files for the current MCP catalogue.
- ba06c56: Add an offline agent evaluation harness and fix the DX issues it surfaced:
  `devicesdk init --no-git` now actually skips `git init` when passed through
  Commander, `init` gains `--no-install` for offline/CI scaffolding,
  `devicesdk logs --json` help and docs now describe the standard
  `{ ok, command, data }` envelope, and `devicesdk backup create --json` returns
  `passphrase_required` as a structured JSON error with a hint. The CLI also
  propagates the per-command `--json` flag to the global error boundary so
  unhandled command errors emit JSON instead of human stderr when `--json` was
  used without `DEVICESDK_OUTPUT=json`.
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
- 3472aa3: Deploy documentation and marketing website automatically on pushes to `main`
  (path-filtered, concurrency-cancelled, least-privilege `contents: read`), with
  build before deploy and manual `workflow_dispatch` still available.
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
- 86351f8: Behaviour change: when `PUBLIC_URL` is an https URL it is now the canonical
  OAuth issuer. Every authorization response redirect (success and error, for
  both DCR and CIMD) includes `iss` (RFC 9207) and authorization-server metadata
  advertises `authorization_response_iss_parameter_supported: true`, plus
  `/mcp` discovery headers use the canonical issuer. Installs without an https
  `PUBLIC_URL` keep the previous behaviour (no `iss`, no announcement, request
  origin as issuer).

  OAuth Client ID Metadata Documents (CIMD, draft-ietf-oauth-client-id-metadata-document-03),
  opt-in via `OAUTH_CIMD_ENABLED=true` with an https `PUBLIC_URL` and a required
  `OAUTH_CIMD_ALLOWED_HOSTS` allowlist:
  - SSRF-safe metadata fetcher (`node:https.request` with pinned DNS lookup,
    binary RFC 6890 special-use IP blocking, no redirects, public IPs only, port
    443, 5 s total timeout, 5120-byte cap, strict JSON content-type, no
    compression, injected resolver/connector test seams). Proxy environment
    variables are unsupported: boot fails when `OAUTH_CIMD_ENABLED=true` and any
    non-empty `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` (upper or lower case) is
    present (`NO_PROXY` is not trusted), and the transport fails closed per
    request if one appears; this avoids Bun 1.3.14's `node:https` env-proxy
    routing.
  - Raw pre-normalization `client_id` validation (https, non-root path, no
    query/fragment/userinfo/dot segments/literal IP, literal comparison),
    document validation (no `client_secret*`, no private key material, public
    auth methods only, grant/response intersection), strict CIMD redirect URIs
    (https or literal loopback http with RFC 8252 variable port; `localhost`
    rejected for CIMD while DCR keeps its old policy).
  - Bounded LRU cache respecting `Cache-Control` (no-store/no-cache never
    cached, TTL clamped 60 s..24 h, errors never cached, no stale fallback),
    in-flight deduplication, concurrency and per-URL/per-host/global/per-IP rate
    limits, and safe error logging (category, hostname, opaque id only).
  - Consent page shows the client hostname, marks `client_name` unverified and
    escaped, shows loopback redirect warnings, never renders logos, and requires
    fresh consent when metadata changes between GET and POST. Fetch/validation
    failures render an error page without redirecting to the client.
  - Migration `0043` adds `oauth_clients.kind` (`dcr`/`cimd`, default `dcr`).
    Minimal CIMD client rows are created only when issuing an authorization code,
    in the same transaction, never overwriting another kind; metadata documents
    are not persisted; token exchange does not refetch metadata; janitor keeps
    clients with valid authorization codes.
  - `client_id_metadata_document_supported: true` is advertised only while CIMD
    is enabled. Dynamic Client Registration remains functional for backwards
    compatibility and is marked deprecated in the docs (MCP 2026-07-28).
  - Docs: OAuth, MCP, self-hosting and `.env.example` document CIMD, its tuning
    variables, allowlist syntax and the `iss` behaviour. RFC 8707 `resource`
    remains deferred as documented debt in `plans/024-mcp-v2.md`.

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

- 277de7a: Document the onboard WS2812 LED of the ESP32-C61-DevKitC-1 as GPIO 8 (was
  GPIO 5) and replace the unsupported `pioWs2812*` examples on the ESP32-C61 and
  ESP32-C3 pages with the portable `OnboardLED` (virtual pin 99) on/off API that
  the ESP32 firmware actually implements.
- 9dd4feb: Add the support matrix page recording build, host/simulation and physical
  validation status per board, and a firmware artifact validation guide.
- 22214f5: Document the firmware guard checker's top-level conjunction rules, YAML
  anchor/alias/merge-key rejection, and the protected `release` environment
  setup steps.
- 3daf27d: Document the firmware workflow publish guards (main ref, explicit dispatch
  opt-in and the release environment prerequisite) and the artifact validator's
  package-install and npmrc behavior.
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
