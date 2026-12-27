---
title: Support Matrix
description: What was compiled, tested without hardware and tested on a real board for each supported board, with the dates of the ESP32-C61 tests.
sidebar:
  order: 1
---

This page records what was verified on each board, and how. A feature that is not listed here may work, but nobody recorded a test of it on that board.

## Matrix

Status on 2026-12-22.

| Board | Compiled | Tested without hardware | Tested on a real board |
|---|---|---|---|
| **ESP32-C61-DevKitC-1 v2.0** (8 MB, N8R2) | Yes | Yes | **Yes**, 2026-12-20 and 2026-12-22 |
| **ESP32** (4 MB) | Yes | Yes | No |
| **ESP32-C3** (4 MB) | Yes | Yes | No |
| **ESP32-S3** (4 MB) | Yes | Yes | No |
| **Raspberry Pi Pico W** | Yes | Yes | No |
| **Raspberry Pi Pico 2 W** | Yes | Yes | No |

The tests on the ESP32-C61 covered the encrypted connection and firmware updates over the network, not every pin feature.

> The improvements to interrupted updates that were tested on 2026-12-22 are not in the firmware release `1.0.0` (`firmware-esp32@v1.0.0`).

### Encryption and updates

| Board | Encrypted connection (TLS) | Firmware updates over the network |
|---|---|---|
| ESP32-C61 (8 MB) | Tested on the board | Tested on the board |
| ESP32, ESP32-C3 (4 MB) | Compiled and tested without hardware | Compiled. The 4 MB layout was tested on an ESP32-C61 |
| ESP32-S3 (4 MB) | Tested in an emulator | Tested in an emulator |
| Pico W, Pico 2 W | Compiled and tested without hardware | Compiled and tested without hardware |

### What each column means

- **Compiled:** the firmware builds from source and the release files have the right layout, version and checksums. It does not mean that somebody ran it.
- **Tested without hardware:** automated tests of the firmware code on a computer, with simulated hardware, plus the tests of the server and the simulator. They cover messages, configuration and logic, not radio, timing or real peripherals.
- **Tested on a real board:** somebody ran it on the board. The date is that of the test, not of every later version.

## ESP32-C61 validation record

The ESP32-C61-DevKitC-1 v2.0 (8 MB flash, N8R2) is the board
used for the tests. This record is for people who work on the firmware. The run of
2026-12-20 (commit `bc946c5`) covered:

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

The 4 MB layout (two slots of 1.9 MB) was tested on the same C61 on 2026-12-27:
updates into the second slot and back into the first, and the return to the
previous firmware after an image that crashes at the start.

## ESP32-S3 test record

No ESP32-S3 was available. On 2026-12-27 the firmware ran in the QEMU emulator of
Espressif, against a real server: start from an image that the server prepared,
connection with TLS, commands, reserved pins, an update over the network, and the
return to the previous firmware after an image that crashes at the start.

The emulator has no Wi-Fi, LED strip or analog inputs, and incomplete encryption
hardware. The test build used Ethernet, a plain LED and encryption in software.

## Pico test record

No Pico was available. On 2026-12-27 the firmware ran in two other ways:

- In an emulator of both chips: the bootloader, the start from both slots, and
  the return to the previous firmware after a crash, a hang, a damaged image or
  an update that nobody confirms.
- The application compiled for Linux, with a real server: connection with TLS,
  an update over the network and its return, reconnection after the server and
  the router restart, and the Wi-Fi setup page.

Not tested: the radio, real timing, power cuts on a real board, and USB after the
start of the bootloader.

## Related

- [Hardware Compatibility](/hardware/) - features and limits of each board.
- [OTA signing and trust keys](/guides/ota-signing/) - how firmware updates are signed.
- [Firmware release checks](https://github.com/device-sdk/devicesdk/blob/main/firmware/docs/validate-artifacts.md) - how the release files are validated.
