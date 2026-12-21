---
"@devicesdk/firmware-pico": patch
---

Restore the `PICO_CA_SLOT_COUNT` definition used by the Pico TLS CA bundle
size and link `src/ca_bundle.cpp` into the firmware target so the Pico
firmware compiles after the pinned-CA slots were split into separate arrays.
