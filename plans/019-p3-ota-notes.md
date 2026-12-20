# P3 OTA implementation notes

- Firmware OTA lives in `devicesdk_main.c`: the WS event only copies a bounded
  `ota_begin`; the main loop closes WS and performs the HTTPS download on the
  current task (no concurrent TLS session). The manifest is verified with the
  P2 canonical parser/mbedTLS before any network I/O; key_id must match a trust
  slot. SHA-256 is streamed while writing the inactive partition.
- Config is in NVS (`devcfg`): a patched USB image seeds it; an unpatched OTA
  image loads it. Trust also remains in NVS. A new patched USB image refreshes
  the config only when the SHA-256 of the six fields (token, SSID, password,
  host, project, device) differs; unpatched OTA images never seed or refresh.
- Install order: signature/manifest -> HTTPS -> size/sha -> `esp_ota_end` ->
  image `esp_app_desc` build_seq/anti-downgrade -> nonce in NVS ->
  `esp_ota_set_boot_partition` -> reboot. A dropped download never writes the
  otadata.
- Post-boot: `PENDING_VERIFY` + `ota_commit` nonce -> `mark_app_valid` and
  floor commit. No commit within 10 min -> `mark_app_invalid_rollback_and_reboot`; the
  clock starts at boot, so an image with no Wi-Fi/TLS still reverts. Ten
  minutes leaves room for a short server outage while bounding a bad image.
  WDT/panic rollback is the bootloader's. An image with no IP, or one that
  connects but never gets a commit, also reverts at the 10-minute boundary. If
  the server keeps offering the same bad build, install/rollback can repeat;
  stop the offer (the floor stays at the previous committed build).
- Server keeps one active attempt per device, serves only an authenticated
  signed artifact with the nonce header, updates state on `ota_result`, sends
  `ota_commit` when the new build reconnects and detects a lower build as a
  rolled-back attempt.
- Tests: firmware host state helpers/anti-downgrade via existing gtest and P2
  vectors; server OTA e2e with a simulator; hardware C61: signed build N -> N+1
  end-to-end, mark_valid/floor, wrong-CA/anti-downgrade/tamper host checks, and
  a forced no-commit rollback (result recorded below). 4 MB boards stay USB-only.

## Round 3 corrections

- `config_load_or_seed` snapshots the sanitized compiled values into local
  buffers before any NVS read, hashes all six fields, and decides through the
  pure `devicesdk_config_seed_decide` (host gtest matrix: empty/complete/partial
  NVS, hash equal/different/missing, unpatched OTA image). A patched USB image
  refreshes NVS when any field changes; an unpatched OTA image never writes.
- Download retries are documented and enforced: same nonce while the attempt is
  active, 5 requests maximum, then 409 `ota_download_limit`; a new offer while
  an attempt is active still returns `ota_in_progress`.
- `ota_result` is matched by nonce (not "the active attempt"), a stale failure
  after commit is ignored, and a lower reported build marks `rolled_back`.
  Rollback inference on reconnect only runs for `downloading`/`verifying`
  attempts quiet for more than 60 s, so a queued `ota_result` wins.
- Rollback timeout is 10 minutes from boot (documented trade-off: tolerates a
  short server outage, still bounds a bad image).
- Main already carries `0040_ota_signing.sql` (P2); `0041_ota_attempts.sql` is
  the next free migration and is introduced by P3 with the status CHECK, the
  partial unique active index and the `requests` counter (amended in place
  before release, not followed by 0042). Development databases created with an
  earlier draft of 0041 must be recreated (drop the DB or the `ota_attempts`
  table); there is no 0042 migration.
- New server tests cover nonce/device binding, retry cap, `ota_result`
  matching/truncation, TTL expiry, the partial index and the route rate limit.
- gtest covers the pure offer/manifest field match, target/device-type match,
  and the config-seed decision matrix.

## Round 4 corrections (second verification pass)

- Config patching used duplicate copies of the credential literals (the runtime
  placeholder comparison), so the USB download patched only one and the board
  seeded NVS with a corrupted value. A single `DEVICESDK_UNPATCHED_IMG` marker
  now distinguishes compiled (USB-patched marker zeroed) from OTA images;
  `downloadFirmware` zeroes it. Credentials are used only once each.
- The compiled config is snapshotted into local buffers before any NVS read and
  the hash covers all six fields; refresh on a new USB token is confirmed on
  hardware.
- An offer rejected before download (signature/build) now closes the WS so the
  pending `ota_result` is flushed by the next handshake; `ota_result` never
  infers a rollback (only reconnect inference after a started download does).
- NVS is unencrypted; documented with the physical-access caveat.

## Hardware results (C61 8 MB)

- USB build1 (patched merged) seeded NVS config; signed app build2 downloaded
  in ~13 s (ota_begin 11.9 s -> "OTA installed" 25.0 s), rebooted into
  PENDING_VERIFY, received ota_commit on reconnect, marked valid and raised the
  build floor to 2. Server recorded `committed`.
- Forced rollback: build4 offer with the server attempt/commit suppressed; the
  device stayed PENDING_VERIFY, logged "OTA commit timeout" at ~304 s, rolled
  back to build3, floor stayed 3.
- Network cut: during a build4 download the server was stopped; the device
  remained on build3 and reconnected when the server returned.
- TLS/WS heap on the same image: 43.6 KB free / 41.0 KB largest before,
  19.0 KB / 17.4 KB after. OTA download heap was not separately instrumented;
  the download runs with WS closed and the same 1 KB buffer.
- Round 4 (all on the C61): build1 -> build2 signed OTA committed (floor 2);
  a flipped signature was refused (`OTA manifest signature invalid`, attempt
  `failed`/`manifest_invalid`); a corrupted stream was refused after the HTTPS
  download (`OTA sha256 mismatch`, `failed`/`download_failed`); an explicit
  build 1 offer was refused (`OTA anti-downgrade refused build 1 (running 2
  floor 2)`, `failed`/`manifest_invalid`). All left build 2 running.
- Config refresh: a patched app with a rotated token refreshed NVS on boot
  (decision complete/unpatched/hash flags, then `config refreshed`), connected
  with the new token; an unpatched OTA image then logged `config loaded from
  NVS` and connected with the same token, proving it does not overwrite NVS.
- No-network/no-WS rollback: a signed app with a bad API host booted,
  refreshed config, logged `PENDING_VERIFY` at 0.66 s and `OTA commit timeout;
  rolling back` at 600.66 s, then booted build 2 (no `mark_valid`, zero WS
  connections while pending). Board was then recovered over USB.

## Review corrections

- Download path is no longer taken from `ota_begin`: it is rebuilt from NVS
  `project_id`/`device_id` + the signed manifest build, with a strict
  alphanumeric/-_ charset (host gtest covers `../`, `@`, CR/LF).
- Server attempts have a 15-minute TTL, a partial unique index for one active
  attempt per device and a status CHECK; `sendOtaBegin` failure marks the
  attempt failed; rollback is inferred only after download starts. Firmware
  sends `ota_result` on manifest/download failure and the server matches/truncates
  the nonce/code.
- Nonce and build-floor commits are checked before/after boot partition writes;
  offers are refused while PENDING_VERIFY or another OTA is queued.
- PENDING_VERIFY timeout runs from boot (not WS connect), so an image that never
  connects rolls back; `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y` remains checked
  for 8 MB.
- NVS config seeding refuses placeholder images and refreshes on a change of
  any field via a SHA-256 hash; OTA images never overwrite config.
- The hardware-only sha test uses `DEVICESDK_OTA_CORRUPT_DOWNLOAD_FILE`; the
  hook is gated on `NODE_ENV=test` and a second download with production
  `NODE_ENV` is asserted intact in the server tests. A marker-less ESP32 asset
  is refused with 400 `firmware_predates_config_marker`; Pico UF2s never touch
  that marker.
- `CONFIG_ESP_MAIN_TASK_STACK_SIZE` is raised to **5120** on all three targets
  (enforced by `check-sdkconfig.py`). On the C61 `app_main` now reports
  **2724 bytes free** (~2396 used) after the config snapshot/hash work; ESP32
  and C3 use the same 5120-byte stack and identical config code but were not
  measured on hardware (verify with the boot log / heartbeat on those boards).
- Extra edge fixes: `heap_guard("OTA download")` runs before allocating the
  HTTPS client; two concurrent `POST /ota` calls return one 200 and one 409
  `ota_in_progress` (unique-index race mapped); the download route enforces the
  15-minute attempt TTL (`409 ota_expired`); the initial note now states the
  USB refresh hash covers all six fields. Restored the Pico legacy-UF2 400 test
  and added an assertion that Pico keeps the config marker intact.
- An offer/reconnect with the same build first marks `committed` with result
  code `superseded` (manual USB flash); a real `ota_result` failure then
  overrides it to `failed`, while no result leaves it committed instead of
  stuck in `verifying` until the TTL.
- Download is single-attempt: the first request moves `offered` to
  `downloading`, retries of the same nonce are allowed while the attempt is
  active (up to 5 requests, within the 15-minute TTL) so a dropped TLS
  connection can resume, and any later/new request is rejected. Responses use
  `Cache-Control: no-store` and the status endpoint never exposes the nonce.


## Extra round: full C61 hardware matrix (2026-12-20, after main-stack change)

Tested on the C61 (8 MB, USB backup `pre-p3-20261220T140810Z.bin`) against the
local TLS server with the P4 leaf+CA chain and test attestation hook:

- Signed OTA build1 -> build2: `ota_begin` 11.97 s -> installed 25.31 s
  (13.34 s download), heap at download start 52,848/30,720 B (free/largest),
  commit + floor 2 on reconnect. Post-TLS heap ~16.4 KB/14.8 KB.
  `app_main` stack HWM: 2724 B free of the new 5120 B stack.
- Negatives refused with real `ota_result`: flipped signature (manifest_invalid),
  corrupted stream (sha256 mismatch -> download_failed), build 1 lower and
  build 2 equal to running (anti-downgrade refused; equal offer overrides the
  `superseded` commit to `failed`).
- Network cut mid-download (server stopped): device stayed on build2; after
  server restart it reconnected and a fresh offer completed build5, floor 5.
- Forced rollback build6 (server commit suppressed): PENDING_VERIFY, no
  mark_valid, `OTA commit timeout; rolling back` at 600,652 ms, back to build5
  (floor stayed 5).
- No-connect rollback build7 (patched bad host, no WebSocket): PENDING_VERIFY,
  zero WS connections, rollback at 600,663 ms to build5.
- Config refresh: rotated token + patched app refreshed NVS and connected with
  the new token; an unpatched OTA app then logged `config loaded from NVS` and
  connected with the same token (NVS not overwritten). Only the token could be
  rotated on this single-AP setup; SSID changes are covered by the hash gtest
  and use the same path.
- Marker-less ESP32 merged image: download refused with 400
  `firmware_predates_config_marker` and actionable message.
- Wrong CA image (server B CA, host A): `Failed to verify peer certificate`
  (TLS handshake refused).
- Soak: 20m41s continuous WSS capture, 1 connection, 0 disconnects/errors;
  heap at connect 40,648/38,912 before and 16,396/14,848 after, stable at end.
- Board finished clean: unpatched 8 MB image, NVS erased, no CA/credentials.

Still not tested on hardware: ESP32/C3 builds (heap/TLS/OTA), changing the
Wi-Fi SSID on a second AP, and a panic/WDT bootloader rollback (the timer and
commit-suppressed paths were exercised; bootloader rollback remains covered by
the sdkconfig check and firmware design).
