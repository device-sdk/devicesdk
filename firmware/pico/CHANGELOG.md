# @devicesdk/firmware-pico

## 1.1.0

### Minor Changes

- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 39bb6f6: The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

  A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.

- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

- afeeac8: A device that loses its Wi-Fi for five minutes opens its setup network by itself, without a restart. Use it to enter the new Wi-Fi after you change your router. If the old Wi-Fi comes back, the device closes its network and connects again.

### Patch Changes

- 7bd8ce6: UART ports use the `parity` of the script. ESP32-C61: SPI works, in place of the onboard LED. Pico: turning input monitoring off stops the events of the pin.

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

- b750b10: Announce capabilities in the `device_connected` handshake: protocol version,
  firmware/device identity, the command types the firmware implements and its
  frame limits. Each firmware derives the list from its own dispatch table and
  refuses commands outside it, so the server can gate unsupported commands
  before the 5 second timeout. Requires a server that speaks protocol 1;
  firmware older than this handshake is rejected.
- f7c377d: Harden the Pico W / Pico 2 W client after the F1.3 capability handshake work:
  - Verify the TLS server hostname/SNI (fail closed) and the WebSocket upgrade
    (random `Sec-WebSocket-Key`, strict 101 + `Sec-WebSocket-Accept` check).
  - Parse WebSocket frames with FIN/fragmentation/continuation support, reject
    binary/oversized/unknown opcodes, cap reassembled messages at the announced
    4608 bytes (`max_frame_bytes`, matching the command-frame limit), reply to
    PING with PONG, send protocol PINGs and close a dead socket after 180 s
    without traffic.
  - Hand whole frames from the lwIP callback to the main loop through a fixed
    ring (no allocation, no exceptions, no PCB teardown in interrupt context);
    assemble fragments and parse/dispatch on the main loop; reject deep or
    truncated JSON with a pre-scan (max depth 16) and answer oversize,
    queue-full or unparseable commands with `command_error`.
  - Reconnect with exponential backoff + jitter (1 s..30 s), time out stuck
    DNS/TCP/TLS handshakes after 15 s, retry a failed boot Wi-Fi association
    instead of halting, and suspend probes for 30 min..6 h after repeated HTTP
    401 token rejections.
  - Validate command bounds: reserved board pins (GP23-25 WiFi, GP29 VSYS),
    integer-only pins, PWM/I2C/SPI frequency and UART baud ranges, UART read
    timeout, display segment count, I2C batch write size and strict hex
    addresses/bytes (no silent truncation).
  - Enable the hardware watchdog by default (8 s) and report optional
    `telemetry` (uptime, free heap, RSSI, reset reason) in the handshake.

### Patch Changes

- c07a5ca: Validate firmware command inputs at the boundary: display_update segment offsets
  and lengths are checked before any cast (rejecting negative, NaN, infinite and
  out-of-range doubles and preventing the `offset + length` overflow), and PWM/GPIO
  calls reject pins outside the hardware range. PWM also rejects a zero frequency
  and clamps the duty cycle.
- c04aa68: Restore the `PICO_CA_SLOT_COUNT` definition used by the Pico TLS CA bundle
  size and link `src/ca_bundle.cpp` into the firmware target so the Pico
  firmware compiles after the pinned-CA slots were split into separate arrays.

## 0.3.2

### Patch Changes

- 1723343: Fix firmware version extraction in the CMake build. The regex matched
  whitespace with the POSIX `[[:space:]]` character class, which CMake's regex
  engine does not support, so every binary silently compiled the `0.0.0-dev`
  fallback and devices reported `0.0.0-dev` in the device_connected handshake and
  the server firmware column. Whitespace is now matched with escape sequences
  (`[ \t\r\n]`), an extraction failure is a hard build error, and a
  cmake-only regression check (firmware/scripts/check_version.cmake) fails if the
  real package.json version is no longer extracted.

## 0.3.1

### Patch Changes

- b5f525b: WiFi reconnect now uses exponential backoff (1s doubling up to 30s, plus jitter) instead of retrying immediately on every disconnect, so a flaky link no longer amplifies into a reconnect storm. Both platforms log the disconnect reason, advertise the device slug as the DHCP hostname so routers show a readable name instead of the vendor default, and log the WebSocket URL plus only the last 4 characters of the API token on connect. IP/RSSI and human-readable transport errors are now logged too, making flaky-link and routing issues diagnosable from the serial log alone.

  Firmware release pipeline: GitHub Releases are now created only when the changeset "Version packages" PR bumps the firmware version, checked against existing release tags so a cancelled or failed publish self-heals on the next firmware push, and the release notes now carry the changeset changelog section for that version instead of a static one-liner.

## 0.3.0

### Minor Changes

- eefbd27: Both firmware platforms now embed their release version and device type at build time (from `firmware/*/package.json`) and report them to the server in the `device_connected` handshake, so the API/CLI/dashboard can display the firmware version a device is running. Firmware built before this change reports no version and is shown as "unknown" (fully backward compatible).

## 0.2.0

### Minor Changes

- 3a687f9: Add DS18B20 (1-Wire) and DHT11/DHT22 sensor support end to end.

  Three new device commands are available from device scripts:
  - `DEVICE.onewireSearch(pin)` - walks the 1-Wire bus and returns one ROM code per DS18B20, so several probes can share a single GPIO.
  - `DEVICE.onewireReadTemperature(pin, rom?)` - reads one addressed probe, or the only probe on the bus when `rom` is omitted (Skip ROM).
  - `DEVICE.dhtRead(pin, "dht11" | "dht22")` - returns temperature and humidity in one command.

  Both firmwares implement the protocols natively: the Pico bit-bangs 1-Wire and DHT on core 1, and the ESP32 drives 1-Wire through `espressif/onewire_bus` (RMT backend, or the UART backend on the ESP32-C61 which has no RMT) with DHT bit-banged in short per-bit critical sections. Scratchpad CRC and DHT checksum failures surface as command errors instead of bogus readings, and DHT reads are rate-limited to one every 2 seconds per pin in firmware.

  The `devicesdk dev` simulator answers all three commands with plausible canned data, and the new `/recipes/ds18b20-probe/` page documents wiring (including the required 4.7 kOhm pull-up) and usage.

## 0.1.1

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

## 0.1.0

### Minor Changes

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

- 291833d: Rename all remaining `iotkit`/`IOTKIT`/`IoTKit` identifiers to `devicesdk`/`DEVICESDK`/`DeviceSDK` across firmware source, build configuration, tests, CI workflows, and documentation.
- 6bcd71f: Switch firmware workflows from rolling releases to versioned releases.
  - `firmware-esp32.yml` and `firmware-pico.yml` now detect whether the firmware package version changed relative to the previous `main` commit and only publish a GitHub Release when bumped (or on `workflow_dispatch`).
  - Each publish creates a unique tag (`firmware-esp32@vX.Y.Z`, `firmware-pico@vX.Y.Z`) instead of recreating rolling tags, avoiding immutable-release / tag-creation rule failures.
  - The Dockerfile queries the GitHub API for the latest versioned release per firmware family and downloads from it.

## 0.0.5

### Patch Changes

- d1d32e2: Fix Pico firmware WebSocket memory-safety bugs and read-back command contract.

  Memory safety (`lib/lwip_ws/ws_client.cpp`): `build_frame` now emits the 16-bit
  extended length, so frames ≥126 bytes (nearly every `command_ack`, which carries
  the server's 36-char id) are no longer silently dropped; the TCP error callback
  no longer calls `altcp_close()` on the already-freed pcb (use-after-free on
  RST/drop/reboot); and the rx loop no longer erases past the buffer end after a
  Close frame (including the rate-limit close). `handle_spi_transfer` guards the
  copy into the 256-byte response buffer.

  Contract: the production inline path now reads `bytes_to_read` (not `length`) and
  the hex-string `register_to_read` (not numeric `register`) for `i2c_read` /
  `spi_read` / `uart_read`, and `i2c_scan_result` / `i2c_read_result` emit the
  contract shapes (`addresses_found` / hex-string `data` arrays). Bumping the
  firmware package triggers a new build and prod firmware deploy.

## 0.0.4

### Patch Changes

- f4e26bd: Cut a new firmware release for Pico and ESP32. No functional firmware changes - this entry bumps the firmware package versions so the "version packages" PR's `package.json` edits trip the path-filtered firmware workflows and rebuild/republish the binaries to R2. This release picks up the repaired R2 upload step (the `--file` path is now anchored to `$GITHUB_WORKSPACE` so `pnpm --filter … exec`'s `apps/api` CWD no longer breaks the upload).

## 0.0.3

### Patch Changes

- 48a3bf9: Cut a new firmware release for ESP32 and Pico. No functional firmware changes - this entry bumps the firmware package versions so the release pipeline rebuilds and republishes the binaries to R2. For ESP32 this picks up the fixed CI pipeline (single-job multi-target build + repaired R2 upload); the previous run built the ESP32 binaries but failed to upload them.

## 0.0.2

### Patch Changes

- 6495035: Cut a new firmware release. No functional firmware changes - this entry exists to bump the Pico and ESP32 firmware package versions so the release pipeline rebuilds and republishes the binaries.
