---
"@devicesdk/firmware-esp32": patch
---

Harden OTA resilience on the ESP32-C61: add test-only
`CONFIG_DEVICESDK_FAULT_INJECT_*` hooks (panic/WDT rollback windows, timing
delays) that `check-sdkconfig.py` rejects in release/CI, log the OTA boot
state/rollback availability and download validation stages, lower the OTA
download largest-block heap guard to avoid false low-heap restarts when the
WebSocket is closed, and document interruption/rollback/power-loss assumptions
in `firmware/esp32/RESILIENCE.md`.
