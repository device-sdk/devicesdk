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
- CLI: `devicesdk flash --flash-size 4|8`.
- Flashing is guarded: `firmware/esp32/scripts/flash.sh` refuses
  `idf.py app-flash` and routes merged/app/reset-otadata/ota-state through the
  sidecar and partition-table checks (app-only preserves NVS and the OTA floor).
