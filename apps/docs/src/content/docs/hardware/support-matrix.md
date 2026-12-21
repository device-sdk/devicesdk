---
title: Support Matrix
description: Build, host-test and physical validation status for each supported board and firmware target
sidebar:
  order: 1
---

This page records what has actually been verified for each supported board,
separately for build artifacts, host/simulation tests, and physical hardware.
It is a status snapshot, not a promise that every feature has been exercised on
every board.

## Matrix

Build/host status is a snapshot from 2026-12-21; the last physical validation
was on 2026-12-20 (commit `bc946c5`). Each row records only what that run
covered.

| Board | Compiled | Simulated / host | TLS / OTA | Physically validated |
|---|---|---|---|---|
| **ESP32-C61-DevKitC-1 v2.0** (8 MB, N8R2) | ✅ ESP32-C61 8 MB target + release artifacts | ✅ ESP32 host tests + server tests + simulator | ✅ Pinned-CA TLS; signed A/B OTA | ✅ **2026-12-20** (`bc946c5`): signed OTA end to end, OTA rollback, pinned-CA TLS, 20m41s soak |
| **ESP32** (4 MB) | ✅ ESP32 4 MB target + release artifacts | ✅ ESP32 host tests + server tests + simulator | TLS: compiled/host only; OTA: n/a (4 MB, USB only) | ❌ Not tested on hardware |
| **ESP32-C3** (4 MB) | ✅ ESP32-C3 4 MB target + release artifacts | ✅ ESP32 host tests + server tests + simulator | TLS: compiled/host only; OTA: n/a (4 MB, USB only) | ❌ Not tested on hardware |
| **Raspberry Pi Pico W** | ✅ Pico W UF2 (CI, GitHub-hosted) | ✅ Pico host tests + server tests + simulator | TLS: pinned-CA slots compiled/host-tested; OTA: n/a (USB only) | ❌ Not tested on hardware |
| **Raspberry Pi Pico 2 W** | ✅ Pico 2 W UF2 (CI, GitHub-hosted) | ✅ Pico host tests + server tests + simulator | TLS: pinned-CA slots compiled/host-tested; OTA: n/a (USB only) | ❌ Not tested on hardware |

### What each column means

- **Compiled:** the firmware target and flash-size variant builds from source
  and produces the expected release artifacts (merged image, sidecars, OTA app
  image where applicable, UF2 for Pico) through CI. Artifact validation checks
  flash layouts, `BUILD_SEQ`, markers, checksums and asset names. It does not
  imply the binary was run.
- **Simulated / host:** automated tests that run without the physical
  microcontroller: firmware host unit tests (compiled for the build host, with
  mocked hardware) and the DeviceSDK simulator/server test suites. These cover
  protocol, parsing, configuration and state logic, not radio, timing or real
  peripheral behaviour.
- **TLS / OTA:** whether the board supports pinned-CA TLS and signed OTA, and
  whether those paths were validated. Only 8 MB boards have the A/B OTA layout;
  4 MB ESP32 boards and both Pico boards are flashed over USB only. Pico has two
  pinned-CA slots compiled and host-tested, but its TLS path has not been run on
  hardware.
- **Physically validated:** exercised on a real board. The date and commit refer
  to the recorded hardware run, not to every later commit.

## ESP32-C61 validation record

The ESP32-C61-DevKitC-1 v2.0 (8 MB flash, N8R2) is the reference board. The
latest recorded hardware run (2026-12-20, commit `bc946c5`) covered:

- Signed OTA from build 1 to build 2: authenticated previous slot, download over
  HTTPS with the pinned CA, signature and image checks, `PENDING_VERIFY`, then
  commit on reconnect and the build floor advancing.
- Refusals for flipped signatures, corrupted downloads, older/equal builds and
  a wrong CA.
- Rollback when the commit was suppressed (10-minute boot timeout) and when the
  board could not connect at all.
- NVS config refresh after a rotated token, and an unpatched OTA image not
  overwriting NVS.
- A 20m41s continuous WSS soak (one connection, zero disconnects/errors) and
  main-task stack headroom on the 5120-byte stack.

Not yet exercised on hardware anywhere: ESP32 and ESP32-C3 (heap, TLS, OTA),
Pico TLS/radio, changing Wi-Fi SSID on a second AP, a panic/WDT-driven
bootloader rollback, and physical power loss during NVS/OTA writes.

## Artifacts and release checks

Firmware artifact validation, layouts, `BUILD_SEQ`, signing vectors and package
packaging are documented in
[`firmware/docs/validate-artifacts.md`](https://github.com/device-sdk/devicesdk/blob/main/firmware/docs/validate-artifacts.md).
For the signing and trust-store design see
[OTA signing and trust keys](/guides/ota-signing/); for flashing and board
details see the [hardware overview](/hardware/) and the
[ESP32 firmware README](https://github.com/device-sdk/devicesdk/blob/main/firmware/esp32/README.md)
/ [Pico firmware README](https://github.com/device-sdk/devicesdk/blob/main/firmware/pico/README.md).
