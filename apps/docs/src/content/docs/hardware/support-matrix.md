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

Build/host status is a snapshot from 2026-12-22; the last physical validation
was on 2026-12-22 and remains limited to the ESP32-C61 8 MB board. Each row
records only what has been verified.

> **Published 1.0.0 firmware:** the OTA resilience improvements validated below
> are in the `main` source tree, but they are **not** in the published `1.0.0`
> firmware release (`firmware-esp32@v1.0.0`). They will be included in a future
> firmware version.

| Board | Compiled | Simulated / host | TLS / OTA | Physically validated |
|---|---|---|---|---|
| **ESP32-C61-DevKitC-1 v2.0** (8 MB, N8R2) | ✅ ESP32-C61 8 MB target + release artifacts | ✅ ESP32 host tests + server tests + simulator | ✅ Pinned-CA TLS; signed A/B OTA | ✅ **2026-12-22**: signed A/B OTA interruption/rollback revalidation, heap-guard retry/restart recovery, task-WDT rollback, post-`mark_valid` panic restart (no rollback) and post-commit 10-minute timer; earlier 2026-12-20 (`bc946c5`): signed OTA end to end, OTA rollback, pinned-CA TLS, 20m41s soak |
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
2026-12-20 baseline run (`bc946c5`) covered:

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

The 2026-12-22 revalidation on the same board covered:

- Network cuts at 0 / 50 / 99 %, truncated and slow responses, a corrupted body
  (SHA-256 mismatch), concurrent OTA offers, and server `SIGSTOP` / `SIGKILL`
  during download: the old build was kept, the server recorded
  `failed/download_failed` and `otadata` was unchanged; the slow-response case
  committed cleanly.
- Reset just after `esp_ota_set_boot_partition` with the server stopped: the
  target booted `PENDING_VERIFY` without a WebSocket connection and committed
  once the server returned.
- Fragmented-heap TLS retry recovery with a C61-only test build using
  `CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG`: three reduced-threshold retries
  reached the bounded low-heap restart, the recovery boot with `heap_low=1`
  retried without another reset, and a successful reconnect reset both
  counters.
- Task watchdog in `PENDING_VERIFY` and panic after `mark_valid` (C61-only
  test fault-injection builds): the WDT reset rolled back to the old build, the
  post-valid panic restarted the same valid build with a single commit, and the
  10-minute boot timer stayed disarmed on that connected build.

Not repeated on hardware with the heap-guard follow-up firmware: UART resets
during download / in the pre-`esp_ota_end` window, panic in `PENDING_VERIFY`,
the 10 s rollback-inference window, the `rolled_back -> verifying` revive, and
the 12 h / 24 min TLS/WSS soaks. Those results remain from earlier commits
(`698934f` / `567288d`).

Still not exercised on hardware anywhere: ESP32 and ESP32-C3 (heap, TLS, OTA),
Pico TLS/radio, changing Wi-Fi SSID on a second AP, and physical power loss
during NVS/OTA writes. All C61 resilience results above come from one C61 8 MB
board; they do not cover 4 MB boards or Pico.

## Artifacts and release checks

Firmware artifact validation, layouts, `BUILD_SEQ`, signing vectors and package
packaging are documented in
[`firmware/docs/validate-artifacts.md`](https://github.com/device-sdk/devicesdk/blob/main/firmware/docs/validate-artifacts.md).
For the signing and trust-store design see
[OTA signing and trust keys](/guides/ota-signing/); for flashing and board
details see the [hardware overview](/hardware/) and the
[ESP32 firmware README](https://github.com/device-sdk/devicesdk/blob/main/firmware/esp32/README.md)
/ [Pico firmware README](https://github.com/device-sdk/devicesdk/blob/main/firmware/pico/README.md).
