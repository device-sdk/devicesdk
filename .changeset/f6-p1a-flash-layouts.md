---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/docs": patch
---

Per-flash-size ESP32 layouts: OTA only on 8 MB boards.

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
