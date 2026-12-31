# @devicesdk/firmware-esp32

## 1.1.0

### Minor Changes

- ef4baa8: Buttons: `this.env.DEVICE.configureButton(pin)` reports `click`, `double_click` and `long_press` in `button_event` messages. It works on ESP32 and Pico with the new firmware, in the simulator, and in `devicesdk inspect` with `button <pin>`.

  Inputs that a script watches with `configureGpioInputMonitoring` are now read every 5 ms instead of 50, also while a slow command runs, and changes shorter than 10 ms are ignored. The new last argument sets that time.

  The Wi-Fi radio of the board no longer sleeps between messages: a command or an event now takes about 30 ms, where it took 100 to 400 ms. The board uses more power while it is awake.

- 5ea42fe: Pulse counters and servos. `configureCounter` and `readCounter` count pulses on the board (flow and energy meters, rain gauges) or follow a quadrature encoder, without losing any while the script is busy or the server is away. `setServo` moves a servo to an angle.

  PWM pins of an ESP32 can now have up to four different frequencies at the same time: before, changing one changed them all. On the Pico, PWM below 2 kHz now has the right frequency.

- b83c1d3: Deep sleep, for an ESP32 on a battery. `deepSleep(seconds)` turns the board off; it then wakes up, connects and runs `onDeviceConnect`. A sleeping device shows as asleep instead of offline, with the time it wakes up, and alerts only when it does not. The "Keep awake" switch of a device holds the sleep back, to update or examine it.
- c7635d3: More free memory: about 70 KB after connecting on the ESP32-C61 instead of 15 KB. The TLS buffers only exist while they are used, and Wi-Fi code runs from flash.
- 15dde7f: Support for the ESP32-S3: set `deviceType: "esp32s3"`, flash it with `devicesdk flash` or from the dashboard, and update it over the network. It was tested in an emulator, not yet on a real board.
- c9d6a53: Fail-safe outputs: `this.env.DEVICE.configureFailsafe(30_000, { 4: "low" })` makes the board set those pins by itself after that long without the server, instead of keeping a relay on. It works on ESP32 and Pico, needs the new firmware, and the device log says when it was used. `devicesdk inspect` has a `failsafe` command.

  ESP32 fixes: PWM reaches the pin again (since 1.0.0 the pin stayed low), also after `setGpioState` on the same pin, and the board no longer restarts when the server is down for more than about 30 seconds.

- c88ee83: Local rules: `this.env.DEVICE.setLocalRules([{ when: { pin: 4, event: "click" }, set: { pin: 5, state: "toggle" } }])` gives the board rules that it follows by itself. They work while the server or the Wi-Fi is down, and after a power cut, because the board saves them. A rule starts with a button, a level or an analog value, can end after some time, and can be limited to the time without a server.

  Fail-safe outputs on an ESP32 now accept pin `99`, the onboard LED.

- 96e9b6c: Boards can connect with MQTT over TLS in place of a WebSocket. Turn on the broker of the server with `MQTT_ENABLED=true`, set `transport: "mqtt"` for a device in `devicesdk.ts` (or choose MQTT in the dashboard) and flash it over USB. Hardware with your own firmware can connect the same way. The device status says how a board is connected, in `transport`. `TransportPlugin` in `@devicesdk/core` describes other transports, which the server loads from `DATA_DIR/plugins`.

  The ESP32 answers over the WebSocket in about 30 ms in every case: some answers waited 50 ms more for the network.

- 130dc31: Offline readings: with `this.env.DEVICE.setOfflineReadings(300, { temperature: { read: "ds18b20", pin: 4 } })` the board reads its sensors by itself while it has no server. It keeps about 3700 values in flash, also after a power cut, and sends them when the server is back, so the state history has no gap.
- 2fb4d19: The ESP32 and the ESP32-C3 update their firmware over the network, like the ESP32-C61, and go back to the previous one when the new one fails. Boards with firmware 1.0.0 need one more flash over USB, because the 4 MB image now has two firmware slots.

  `devicesdk test` no longer fails a step when the script sends an optional field as `undefined`.

- 4e8023a: Serial data that arrives by itself: after `this.env.DEVICE.uartListen(port)`, each line arrives in `onMessage` as `uart_data`, without `uartRead`. A message can also end with other bytes (`end`) or after a silence (`idleMs`). `NextionDisplay` has `listen()` and `touch(message)`, so a script can react to a touch on the panel.

  A Pico now keeps about 2000 bytes between two `uartRead` calls; before, it kept 32.

- a5f6ff2: Change an ESP32's Wi-Fi from a phone. A device that can't join its network opens its own WPA2 network with a setup page for the Wi-Fi and server address. The dashboard's **Change Wi-Fi** button and `devicesdk wifi <device>` show its name and password. Leave the Wi-Fi name empty when flashing from the dashboard to set it up later.

  ESP32 boards can now join open Wi-Fi networks, and `devicesdk flash --host https://...` no longer writes the `https://` into the device, which kept it from connecting.

- afeeac8: A device that loses its Wi-Fi for five minutes opens its setup network by itself, without a restart. Use it to enter the new Wi-Fi after you change your router. If the old Wi-Fi comes back, the device closes its network and connects again.

### Patch Changes

- e72a2f1: `setGpioState(99, ...)` turns on the onboard LED of every ESP32 board. The firmware refused pin 99 before, so the first script of `devicesdk init` did nothing on an ESP32.
- 1da714a: Harden OTA resilience on the ESP32-C61: add test-only
  `CONFIG_DEVICESDK_FAULT_INJECT_*` hooks (panic/WDT rollback windows, timing
  delays, fragmented-heap TLS window) that `check-sdkconfig.py` rejects in release/CI, log the OTA boot
  state/rollback availability and download validation stages, tune the
  per-target OTA largest-block heap guard (18 KiB C61 with documented margin,
  16 KiB default elsewhere), re-evaluate the heap guard before every automatic
  TLS reconnect retry and, after 3 consecutive reduced-threshold failures, fall
  back to the persisted low-heap restart path bounded by the heap_low restart
  budget; a successful connection resets both counters to zero. Double-check built
  client images for `FAULT_INJECT` strings in `build-variants.sh` and document
  interruption/rollback/power-loss assumptions in `firmware/esp32/RESILIENCE.md`.
- 7bd8ce6: UART ports use the `parity` of the script. ESP32-C61: SPI works, in place of the onboard LED. Pico: turning input monitoring off stops the events of the pin.
- 39bb6f6: The Pico W and the Pico 2 W update their firmware over the network, and change their Wi-Fi from a phone, like the ESP32 boards. Flash a Pico over USB one last time to get this. An update that fails goes back to the previous firmware by itself.

  A Pico now connects again after the server or the router restarts. With firmware 1.0.0 it stayed offline until a restart.

- 72cc75a: ESP32: the task that receives commands had only about 700 bytes of stack left during a large `display_update`, close to a crash; it now has about three times as much. A command that does not fit in memory is answered with "Invalid JSON or not enough memory" instead of "Invalid JSON".

  Internal: the device session of the server and the main file of the ESP32 firmware were split into smaller parts, without other changes in behavior.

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

- ed6431d: Report boot telemetry in the `device_connected` handshake, matching the Pico
  firmware: `payload.telemetry` now carries `uptime_ms`, `free_heap_bytes`,
  `largest_free_block_bytes`, `rssi_dbm` and `reset_reason`. The reset reason
  uses the shared vocabulary (`power_on`, `watchdog`, `task_wdt`, `panic`,
  `brownout`, `command_reboot`, ...); an operator-requested reboot is recorded in
  NVS before the reset so it is not reported as a crash. The object is additive,
  fits the existing 1024-byte handshake buffer and is covered by host tests.

### Patch Changes

- 9115fbf: Drive addressable RGB LEDs (WS2812) from ESP32 firmware:
  - Implement `pio_ws2812_configure` and `pio_ws2812_update` in
    `firmware/esp32` (HAL + command dispatch) for targets built with
    `CONFIG_DEVICESDK_LED_IS_ADDRESSABLE`, reusing the `led_strip` component:
    RMT where the chip has it, SPI backend (2.5 MHz, 3 SPI bits per WS2812 bit)
    on the ESP32-C61. The classic ESP32 default does not enable or announce them.
  - Advertise both commands in the `device_connected` capability handshake, so
    `DeviceSender.pioWs2812Configure/Update` works end to end instead of failing
    with `command_not_supported`.
  - Validate pins like the other GPIO commands (integer 0..255 at the parser,
    target output-capable range in the HAL) and cap updates at the 291 pixels
    that fit in the server's 4096-byte payload. Reconfiguring a strip restores
    the previous one on failure, and all strip access is mutex-protected because
    blink runs on the main task while commands run on the worker.
  - The command names stay shared with the Pico firmware (only Pico uses PIO);
    docs now list ESP32 support and the SPI fallback.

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

- 33a0229: Harden the ESP32 WebSocket client and command handling: reassemble frames
  larger than the client rx buffer instead of parsing truncated JSON, answer
  validation failures with `command_error` instead of leaving the server to time
  out, parse hex addresses and data strictly, include the bus/port in SPI and
  UART read responses, cap SPI/UART read requests at the response buffer size,
  acknowledge `configure_gpio_input_monitoring` disable requests, bound the send
  timeout, and stop reconnecting after repeated HTTP 401 handshake rejections.
- 277de7a: Point the ESP32-C61 default LED pin at GPIO 8, where the ESP32-C61-DevKitC-1
  wires its addressable RGB LED, so the boot blink codes and remote control on
  virtual pin 99 actually light the onboard LED. Only the esp32c61 default
  changes; the ESP32 (GPIO 2) and ESP32-C3 (GPIO 8) targets are untouched.
- c07a5ca: Validate firmware command inputs at the boundary: display_update segment offsets
  and lengths are checked before any cast (rejecting negative, NaN, infinite and
  out-of-range doubles and preventing the `offset + length` overflow), and PWM/GPIO
  calls reject pins outside the hardware range. PWM also rejects a zero frequency
  and clamps the duty cycle.

## 0.3.3

### Patch Changes

- 1723343: Fix firmware version extraction in the CMake build. The regex matched
  whitespace with the POSIX `[[:space:]]` character class, which CMake's regex
  engine does not support, so every binary silently compiled the `0.0.0-dev`
  fallback and devices reported `0.0.0-dev` in the device_connected handshake and
  the server firmware column. Whitespace is now matched with escape sequences
  (`[ \t\r\n]`), an extraction failure is a hard build error, and a
  cmake-only regression check (firmware/scripts/check_version.cmake) fails if the
  real package.json version is no longer extracted.

## 0.3.2

### Patch Changes

- 93a0869: Fix a hard crash that bricked single-core ESP32 targets (ESP32-C3/C61): the worker task was created pinned to core 1, but on single-core chips `xTaskCreatePinnedToCore` asserts on any core ID other than 0 (ESP-IDF FreeRTOS, `freertos_tasks_c_additions.h:163`). The task creation runs right after `wifi_init_sta()` on every boot, so a device that failed its first WiFi attempt crashed into a permanent reboot loop before the WiFi backoff retry could fire (observed as a crash immediately after `wifi disconnected, reason=2` + `Failed to connect`). The task is now pinned to `configNUM_CORES - 1` (APP_CPU on dual-core ESP32, core 0 on single-core parts), preserving the DHT bit-bang isolation on dual-core while letting single-core targets boot and retry.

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

- 6bcd71f: Switch firmware workflows from rolling releases to versioned releases.
  - `firmware-esp32.yml` and `firmware-pico.yml` now detect whether the firmware package version changed relative to the previous `main` commit and only publish a GitHub Release when bumped (or on `workflow_dispatch`).
  - Each publish creates a unique tag (`firmware-esp32@vX.Y.Z`, `firmware-pico@vX.Y.Z`) instead of recreating rolling tags, avoiding immutable-release / tag-creation rule failures.
  - The Dockerfile queries the GitHub API for the latest versioned release per firmware family and downloads from it.

## 0.0.6

### Patch Changes

- d62ba47: Boot panel now shows "Server" while the WebSocket connection is in progress and switches to "Connected" once the server connection succeeds (it previously showed "Server" at the moment of connection, which was ambiguous). On disconnect it reverts to "Server" until it reconnects. As before, the first cloud `display_update` after the `device_connected` handshake overwrites this status text - so a panel stuck on "Server" now unambiguously means the device never finished connecting to the server, while "Connected" confirms the link is up and it's waiting on the cloud's first frame.

## 0.0.5

### Patch Changes

- 3fc55a4: Fix ESP32 firmware WebSocket contract for read-back commands. `i2c_read`,
  `spi_read`, and `uart_read` parsed the wrong payload field (`length` instead of
  `bytes_to_read`), and `i2c_read` read `register` as a number instead of the
  hex-string `register_to_read` - so these commands were silently dropped on real
  hardware and the server timed out after 5s. The `i2c_read_result` and
  `i2c_scan_result` responses now emit the contract shapes (`data: string[]` /
  `addresses_found: string[]`). Bumping the firmware package triggers a new build
  and prod firmware deploy.
- 1c8a770: ESP32: detect half-open WebSocket connections and auto-reconnect. The client now
  enables protocol-level WebSocket PING/PONG (`ping_interval_sec` / `pingpong_timeout_sec`)
  plus TCP keep-alive. Previously the only keepalive was a fire-and-forget app-level
  `{"type":"ping"}` text frame the server never replies to, so a half-open TCP drop
  (home-router/NAT idle timeout, ~15 min) went unnoticed: the device kept believing it
  was connected, never reconnected, and the server's connection-gated per-device cron
  alarm stayed cancelled forever - the device showed `● online` while its cron/clock
  froze. With protocol ping/pong, a missing PONG (the runtime PONGs every PING for free
  without waking the hibernating server object) now tears the dead connection down and
  triggers auto-reconnect, which re-sends `device_connected` and re-arms the cron. The
  steady ping traffic also keeps NAT mappings warm, avoiding the idle drop in the first
  place. Closes the firmware side of the "cron stops after ~15 min while still online"
  issue for ESP32 (esp32 / esp32c3 / esp32c61); Pico's raw-lwIP client is tracked
  separately.

## 0.0.4

### Patch Changes

- f4e26bd: Cut a new firmware release for Pico and ESP32. No functional firmware changes - this entry bumps the firmware package versions so the "version packages" PR's `package.json` edits trip the path-filtered firmware workflows and rebuild/republish the binaries to R2. This release picks up the repaired R2 upload step (the `--file` path is now anchored to `$GITHUB_WORKSPACE` so `pnpm --filter … exec`'s `apps/api` CWD no longer breaks the upload).

## 0.0.3

### Patch Changes

- 48a3bf9: Cut a new firmware release for ESP32 and Pico. No functional firmware changes - this entry bumps the firmware package versions so the release pipeline rebuilds and republishes the binaries to R2. For ESP32 this picks up the fixed CI pipeline (single-job multi-target build + repaired R2 upload); the previous run built the ESP32 binaries but failed to upload them.

## 0.0.2

### Patch Changes

- 6495035: Cut a new firmware release. No functional firmware changes - this entry exists to bump the Pico and ESP32 firmware package versions so the release pipeline rebuilds and republishes the binaries.
