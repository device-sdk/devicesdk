# DeviceSDK ESP32 firmware

ESP-IDF (C) firmware that connects an ESP32-family board to the **DeviceSDK server you run
yourself** over a WebSocket, so your TypeScript device script can drive the hardware
(GPIO, PWM, ADC, I2C, SPI, UART, onboard LED, optional OLED) and receive events back in
real time.

**Supported targets:** ESP32, ESP32-C3, ESP32-C61.

On a LAN the connection is plain `ws://<server>:<port>`; for a bare hostname it uses TLS on
443 (`wss://`). The firmware picks plain WS whenever the configured host contains an
explicit `:port` - see [`main/devicesdk_main.c`](main/devicesdk_main.c) and the root `AGENTS.md`
for the heuristic.

## You normally don't build this

End users do **not** compile this firmware. Run:

```bash
devicesdk flash <device>
```

The CLI downloads the prebuilt image for your board and flash size
(`<target>-4mb-client.bin` or `<target>-8mb-client.bin`; `devicesdk flash
--flash-size 8` for the 8 MB A/B variant) and the server patches **your**
configuration - Wi-Fi SSID/password, API token, server host, and project/device IDs -
into the binary before flashing it over serial (`esptool`). Prebuilt binaries are
published to versioned GitHub Releases (tagged `firmware-esp32@vX.Y.Z`) only when
the changeset "Version packages" PR bumps the firmware version, and bundled into the
Docker image.

**Flash size matters:** only boards with **8 MB** get the A/B OTA layout
(`partitions-8mb-ota.csv`: `ota_0`/`ota_1`/`otadata`/`coredump`). 4 MB boards
(e.g. the ESP32-C3 Super Mini) keep the single `factory` layout, have no OTA and are
updated over USB only. The firmware reports its flash size and the derived `ota`
capability in the handshake; the server refuses OTA on boards without it.

### Build sequence and trust store (P1b)

- `firmware/BUILD_SEQ` is a monotonic release counter. The build appends it to
  the package version as `MAJOR.MINOR.PATCH+SSSSSSSSSS` (ten digits, e.g.
  `0.3.3+0000000042`), and the server parses `build_seq` from that suffix.
  Pre-release versions (`-rc.1`, `-beta.2`) keep package.json's version without
  the suffix, so they are not build_seq-versioned. The CI gate has two modes:
  while package.json's version has no release tag, `BUILD_SEQ` must be greater
  than the newest `firmware-esp32@v*` tag (a missing file in that tag counts as
  0); once the tag exists, a re-run must match the value stored in the tag, so
  completing a partial release is not blocked. Tags that predate `BUILD_SEQ`
  are ignored. `firmware/scripts/test_check_build_seq.py` covers both modes.
  The automated **Version Packages** PR increments `firmware/BUILD_SEQ`
  together with the package version bump through the root `version-packages`
  script (`changeset version` followed by `scripts/bump-build-seq.mjs`). The
  script increments it by one when `firmware/esp32/package.json`'s version
  differs from HEAD and `BUILD_SEQ` has not already advanced relative to HEAD:
  re-runs and uncommitted manual advances are idempotent, while an advance
  already committed on main is part of HEAD and receives one more increment,
  which stays monotonic and valid. Invalid or out-of-range values fail. It
  needs no git tags (the release checkout is shallow) and
  `scripts/bump-build-seq.test.mjs` covers it in CI. Do not edit
  `firmware/BUILD_SEQ` manually for a release: the release tag records the
  value and a re-run must match it.
- `main/trust_store.c` owns the declarative OTA-key/pinned-CA state. The
  in-image `TRUST_BLOCK` is a fixed 4,830-byte placeholder with an **invalid
  CRC** (only magic/version non-zero), so booting an unpatched release/OTA image
  never overwrites NVS. A USB download patches it to a neutral inactive record
  (no key, no CA) and fixes the CRC. When keys/CAs are introduced, the server
  fills the same record.
- Two NVS blobs (`trust_a`/`trust_b`, namespace `devcfg`) hold the active state
  with CRC and `trust_seq`. Boot uses the valid blob with the higher sequence
  and writes the next rotation into the slot with the lower sequence before
  `nvs_commit`, so a power cut always leaves one valid copy. Reseeding from
  `TRUST_BLOCK` keeps the hash of the compiled block (`cfg_hash`) and never
  lowers `trust_seq`; an image whose block is older than NVS is ignored. If the
  hash write keeps failing, seeding stops after three boots; when NVS already
  holds the same state only the hash is retried, not the trust blobs.
- 4 MB boards use a reduced profile (1 OTA key, 2 CAs of at most 1 KB) because
  the 4 MB NVS is only six 4 KB pages; 8 MB boards keep the full 2-key/3-CA
  profile. `scripts/nvs_budget.py` models NVS pages, blob chunks and the
  one-page GC reserve: the reduced 4 MB store needs three blob pages plus one
  GC page (4/6), while the full store needs 7/6 and does not fit. `nvs_partition_gen` also accepts three max-size blobs in 0x6000,
  but that only proves a one-shot image, not the runtime log/GC cycle. The
  trust store's boot buffers are heap-allocated and freed before Wi-Fi starts;
  only the active ~4.7 KB store remains resident (`.bss` drops by 19,280 B on
  all three targets).
- The handshake adds optional `build_seq`, `trust_seq`, `ota_key_ids[]` and
  `ca_ids[]`. The server treats them as advisory, parses each in isolation and
  never rejects a handshake because of them; the version suffix remains the
  authoritative `build_seq`.
- P2 adds `main/ota_canonical.c` and the shared
  `test/vectors/ota_signing_vectors.json`: canonical `ota_manifest` and
  `trust_update` documents are verified with mbedTLS in the firmware and in the
  host gtest. OTA transfer/rollback remains off until P3; USB downloads patch
  the TRUST_BLOCK with the server's active+standby public keys.


The rest of this document is for **firmware contributors** building from source. See
[`IMPLEMENTATIONS.md`](IMPLEMENTATIONS.md) for the architecture.

## Building from source (contributors)

### Prerequisites

- [ESP-IDF](https://docs.espressif.com/projects/esp-idf/en/stable/) (CI pins **v5.5.1**).
  Install and export it (`. $IDF_PATH/export.sh`).
- The managed components are pulled automatically from `main/idf_component.yml`
  (`esp_websocket_client`, `led_strip`).

### Configure, build, flash

```bash
# 4 MB factory layout (no OTA) or 8 MB A/B OTA layout:
export SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.esp32c61;sdkconfig.defaults.8mb"
idf.py set-target esp32c61     # or esp32 / esp32c3
idf.py build
```

`scripts/build-variants.sh` builds the whole release matrix (esp32-4mb, esp32c3-4mb,
esp32c61-8mb) into `dist/` with the merged image, the OTA app image and a sidecar
(`<target>-<size>.json`). Validate the artifacts without publishing with
`python3 firmware/scripts/validate-artifacts.py` (see
[`firmware/docs/validate-artifacts.md`](../docs/validate-artifacts.md)). Flashing is guarded: use `scripts/flash.sh flash-merged|flash-app|reset-otadata|
ota-state`. `idf.py app-flash`/`idf.py flash` are not refused by the tool itself
(they are IDF commands) but are unsupported: they ignore the device partition
table and can pair a stale `otadata` with a new app, so the repo scripts never
invoke them. The local `esp32dev` helper delegates to this script.

> The Wi-Fi/token/host/project/device values in [`main/config.h`](main/config.h) are
> **placeholders**. They are patched per device at `devicesdk flash` time - do not commit
> real credentials here. The onboard LED pin/type is configured via
> `idf.py menuconfig` → *DeviceSDK Configuration* (defaults are set per target in
> `sdkconfig.defaults.<target>`).

A merged flash (`flash-merged`) always erases the whole flash, **including NVS
and the OTA floor** (the merged image covers the NVS/otadata regions with 0xFF);
with `--change-layout` it also erases a device that currently runs a different
partition table. An app-only flash (`flash-app`) preserves NVS and the floor and
writes `otadata` separately.

The build produces `build/devicesdk-client.bin`. CI repackages bootloader + partition table +
app into the per-target/per-size `<target>-<size>-client.bin` artifacts the CLI flashes
(bootloader offset `0x1000` on ESP32, `0x0` on the RISC-V C3/C61; app at `0x10000` on the
factory layout and `0x20000` on the 8 MB OTA layout). The sidecar records the layout,
flash size, app offset and partition-table hash so a flash can be validated against the
device before writing.

## Device status

### Onboard LED (boot blink codes)

- **1 blink** - booting.
- **2 blinks** - Wi-Fi connected.
- **3 blinks** - connected to the DeviceSDK server.

After connecting, the LED (virtual **pin 99**) is available for remote control.
On builds with `CONFIG_DEVICESDK_LED_IS_ADDRESSABLE` (default on the ESP32-C61
DevKitC-1 and ESP32-C3 DevKitM-1, GPIO 8; default off on the classic ESP32) the
strip also implements `pio_ws2812_configure` (`{pin, num_leds}`) and
`pio_ws2812_update` (`{pixels: [[r,g,b], ...]}`) - the commands behind
`this.env.DEVICE.pioWs2812Configure/Update`. Those commands are advertised in the
handshake only on such builds; otherwise the server reports
`command_not_supported`. The C61 has no RMT, so the `led_strip` SPI backend
drives the data line; the C3 uses RMT. At most 291 pixels fit in one update
(the server's 4096-byte payload cap). Virtual pin 99 keeps aliasing the onboard
LED only while the strip is configured on the onboard pin; on any configured pin,
`set_gpio_state` still switches pixel 0 on/off.

### OLED (boards with the built-in display)

The boot panel shows `Booting` → `WiFi` → `Server` (while the WebSocket is connecting) →
`Connected`. A panel stuck on `Server` means the device reached Wi-Fi but never finished
connecting to your server. On disconnect it reverts to `Server` and retries (with backoff
if the server rate-limits reconnections).

## Reliability testing

The firmware is exercised on real hardware, not only in the host unit tests.
Two code paths exist for that and are worth keeping healthy:

- `main/ws_json_guard.h` rejects frames nested deeper than `WS_JSON_MAX_DEPTH`
  *before* `cJSON_Parse`/`cJSON_Delete` recurse on the WebSocket task stack.
  `main/ws_rx_state.c` is the reassembly state machine (chunked frames, RFC
  6455 continuation frames, control opcodes, out-of-order chunks) and
  `main/ws_rx_frame.h` the byte accumulator; a message of exactly the
  announced `max_frame_bytes` (4608) is accepted and 4609+ is rejected with a
  `command_error` carrying the recovered id, so the caller fails fast instead
  of timing out. Both are covered by host tests.
- Reserved pins (MSPI flash/PSRAM, UART0) are refused by every hardware
  command - GPIO, PWM, I2C, SPI, UART, OneWire and DHT - with a
  `command_error`; driving a flash pin remotely used to crash the chip.
- `CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S` (default `0`, off) logs a periodic
  line with free/minimum free heap, the largest free block, the WebSocket
  retry/auth counters and the stack high-water marks of the WebSocket and
  worker tasks. Enable it (e.g. `=30`) in a **diagnostic** build for long
  soaks; it is noisy and stays out of production images.

Host tests (`test/`) cover the parser guards, the worker handlers and the
accumulators. The on-device battery covers: repeated resets (time to
`device_connected`, reset reasons, panics), continuous command soaks, oversize
and fragmented frames at/over 4608 bytes, malformed JSON and fuzzed payloads,
token rotation/revocation while connected, server outages from seconds to
half an hour, half-open connections (no PONG → teardown), server flapping and
a slow server (delayed upgrade). Expected recovery behaviour: exponential
backoff 1, 2, 4, 8, 16, then ~30 s (plus 0-20 % positive jitter), reset on every successful
handshake; a revoked token is retried 5 times and then suspended for 30 min,
so a device cannot hammer a server or need a reflash after a transient 401.

## Handshake telemetry

The `device_connected` frame carries an optional `payload.telemetry` object
(additive; older servers ignore it and the server drops a malformed one
without rejecting the handshake):

| Field | Meaning |
| --- | --- |
| `uptime_ms` | milliseconds since boot |
| `free_heap_bytes` | free heap |
| `largest_free_block_bytes` | largest contiguous free block |
| `rssi_dbm` | Wi-Fi RSSI (0 when not associated) |
| `reset_reason` | `power_on`, `software`, `panic`, `task_wdt`, `watchdog`, `brownout`, `deepsleep`, `external`, `sdio`, `command_reboot`, `unknown` |

`command_reboot` is written to NVS immediately before an operator-requested
`reboot` command resets the chip, so the next handshake does not report a
software reset as a crash. The object adds ~150 bytes; the 1024-byte handshake
buffer has room for it with all 26 capabilities (host-tested).

## Remote control protocol

Once connected, the device handles `{ "type": ..., "payload": ... }` command frames over
the WebSocket and replies with `command_ack` / a typed `*_result` / `command_error`, plus
`pin_state_update` events for monitored inputs. Supported commands include `set_gpio_state`,
PWM, the I2C/SPI/UART families, `get_temperature`, `watchdog_*`, and `reboot`. From a device
script you use the higher-level `this.env.DEVICE` API rather than raw frames; this is the
underlying firmware protocol (see [`IMPLEMENTATIONS.md`](IMPLEMENTATIONS.md)).
