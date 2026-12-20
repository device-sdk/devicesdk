---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

OTA client and signed install (P3 of plans/017).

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
