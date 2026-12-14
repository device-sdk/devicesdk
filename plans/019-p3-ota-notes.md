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
