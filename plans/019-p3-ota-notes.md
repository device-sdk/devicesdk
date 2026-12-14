# P3 OTA implementation notes

- Firmware OTA lives in `devicesdk_main.c`: the WS event only copies a bounded
  `ota_begin`; the main loop closes WS and performs the HTTPS download on the
  current task (no concurrent TLS session). The manifest is verified with the
  P2 canonical parser/mbedTLS before any network I/O; key_id must match a trust
  slot. SHA-256 is streamed while writing the inactive partition.
- Config is in NVS (`devcfg`): a patched USB image seeds it; an unpatched OTA
  image loads it. Trust also remains in NVS. A new patched USB image refreshes
  the config only when the compiled token differs.
- Install order: signature/manifest -> HTTPS -> size/sha -> `esp_ota_end` ->
  image `esp_app_desc` build_seq/anti-downgrade -> nonce in NVS ->
  `esp_ota_set_boot_partition` -> reboot. A dropped download never writes the
  otadata.
- Post-boot: `PENDING_VERIFY` + `ota_commit` nonce -> `mark_app_valid` and
  floor commit. No commit within 5 min -> `mark_app_invalid_rollback_and_reboot`.
  WDT/panic rollback is the bootloader's. No IP means PENDING_VERIFY until
  recovery; accepted limitation.
- Server keeps one active attempt per device, serves only an authenticated
  signed artifact with the nonce header, updates state on `ota_result`, sends
  `ota_commit` when the new build reconnects and detects a lower build as a
  rolled-back attempt.
- Tests: firmware host state helpers/anti-downgrade via existing gtest and P2
  vectors; server OTA e2e with a simulator; hardware C61: signed build N -> N+1
  end-to-end, mark_valid/floor, wrong-CA/anti-downgrade/tamper host checks, and
  a forced no-commit rollback (result recorded below). 4 MB boards stay USB-only.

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
- Anti-downgrade, manifest type/signature/sha corruption and wrong CA are
  covered by the host mbedTLS/server tests; a lower build cannot be signed by
  the server after a higher one.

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
- Download is single-use (`offered` -> downloading; second request 409),
  `Cache-Control: no-store`, status does not expose the nonce.
