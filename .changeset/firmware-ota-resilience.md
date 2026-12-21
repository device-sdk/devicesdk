---
"@devicesdk/firmware-esp32": patch
---

Harden OTA resilience on the ESP32-C61: add test-only
`CONFIG_DEVICESDK_FAULT_INJECT_*` hooks (panic/WDT rollback windows, timing
delays) that `check-sdkconfig.py` rejects in release/CI, log the OTA boot
state/rollback availability and download validation stages, tune the
per-target OTA largest-block heap guard (18 KiB C61 with documented margin,
16 KiB default elsewhere) and bound the fragmented-TLS retry path after 3
consecutive failures so it cannot skip restart forever. Double-check built
client images for `FAULT_INJECT` strings in `build-variants.sh` and document
interruption/rollback/power-loss assumptions in `firmware/esp32/RESILIENCE.md`.
