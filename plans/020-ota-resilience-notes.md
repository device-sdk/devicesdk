# U2 — firmware OTA resilience on ESP32-C61 (2026-12-21)

Bench: ESP32-C61-DevKitC-1 (8 MB, A/B layout), local TLS server with pinned
leaf+CA chain, signed OTA manifests and the test-only attestation hook
(`NODE_ENV=test`). Hardware scripts, serial capture, test keys/CA and patched
images live outside the repository (mode 600, deleted after use).

## Task A — download interruption matrix

> **Validation status:** these 15/15 cases were obtained with the firmware at
> `698934f`, BEFORE `b192384` (OTA guard at 20,000 B, no `heap_frag` counter,
> no 10 s rollback-inference window). Hardware revalidation of the corrected
> firmware via `revalidate-after-fix.sh` is **PENDING**; the 18 KiB threshold,
> counter behavior and 10 s window are host-tested/built only, not yet
> validated on hardware.

| Case | Expected | Observed | Time |
| --- | --- | --- | --- |
| cut at start (6,000 B) | old build, `download_failed`, otadata unchanged | build 100 kept, `failed/download_failed`, otadata unchanged | 4.6 s |
| cut ~25 % | same | build 100 kept, `failed/download_failed`, otadata unchanged | 6.3 s |
| cut ~50 % | same | build 100 kept, `failed/download_failed`, otadata unchanged | 8.5 s |
| cut ~75 % | same | build 100 kept, `failed/download_failed`, otadata unchanged | 10.8 s |
| cut ~99 % | same | build 100 kept, `failed/download_failed`, otadata unchanged | 13.1 s |
| UART reset during download ~25 % | old build after reset, server infers rollback | build 100, `rolled_back/rollback_detected`, otadata unchanged | 11.8 s |
| UART reset during download ~50 % | same | build 100, `rolled_back/rollback_detected`, otadata unchanged | 15.4 s |
| UART reset in `esp_ota_end` window | old build, otadata unchanged | build 102, `rolled_back/rollback_detected`, otadata unchanged | 23.2 s |
| UART reset just after `set_boot`, server down | new image PENDING_VERIFY until server returns, then commit | build 150 PENDING_VERIFY with no WS while server down; commit on reconnect, attempt committed, floor 150 | 26.2 s |
| server SIGSTOP while serving download | timeout, old build, `download_failed` | 60 s read timeout, build 102, `failed/download_failed` | 64.5 s |
| server SIGKILL while serving download + restart | failure, old build, recovery | build 102, `failed/download_failed`, server restarted | 10.7 s |
| slow response (50 KB/s throttle) | download completes and commits | build 101 committed, floor 101 | 33.8 s |
| truncated body (~50 % EOF) | old build, `download_failed` | build 100, `failed/download_failed`, otadata unchanged | 10.5 s |
| corrupted body (SHA mismatch) | old build, `download_failed` | `OTA sha256 mismatch`, build 102, `failed/download_failed` | 16.9 s |
| concurrent `POST /ota` (x2) | one 200 + one 409 `ota_in_progress` | statuses [200, 409], code `ota_in_progress`; cut download failed cleanly | 10.9 s |
| recovery after failures | fresh offer commits | build 150 downloaded, committed on reconnect, floor 150 | included in set_boot case |

Notes:
- Network cuts/truncation/throttling used a LAN TCP proxy on the existing
  allowed port; reset injection used UART DTR/RTS. Server SIGSTOP/SIGKILL used
  the test-only `DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS` hook (ignored outside
  `NODE_ENV=test`) so the response body was not already queued in kernel
  buffers when the process was stopped/killed. Without the hook, SIGSTOP did
  not stop already-queued loopback bytes.
- Bug fixed: after a failed download the heap had ~52 KB free but largest block
  ~21 KB; the 28 KB largest-block guard restarted the chip before the WS
  reconnect, dropping `ota_result`. Added `CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST`
  (18 KiB on C61, leaving ~3 KiB margin below the single measured 21 KB
  minimum; 16 KiB default for unmeasured ESP32/C3) and a fragmented-heap
  fallback for TLS connect when free heap is >= 42 KB. Consecutive reduced-
  threshold TLS failures are persisted (`heap_frag`) and after 3 the guard
  returns to the restart path, bounded by `heap_low` and
  `CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS`. Server-side `deviceSession` infers
  `rolled_back` for `downloading`/`verifying` after a 10 s quiet window from
  `updated_at` (so a spurious handshake during a legitimate download does not
  lose the OTA) and clears stale `offered` attempts after a 2 s grace. An
  inferred `rolled_back` is treated as a failure until the real `ota_result`
  arrives or the target-build reconnect revives the attempt to `verifying`
  within the 15-minute TTL (the handshake carries `build_seq`, not the nonce).
  Revive limit: a new OTA offer created in the inference/boot window becomes
  the active attempt and takes precedence (the old attempt is not revived and
  the nonce differs), and a manual USB flash has no pending nonce/`ota_result`,
  so a same-build reconnect can only mark an offered/verifying attempt
  committed as superseded. The 18 KiB/`heap_frag`/10 s behavior above is not
  yet hardware-validated (see validation note).

## Task B — bootloader rollback via panic/task WDT

> **Validation status:** the 3/3 cases and timer check below were obtained with
> the firmware at `698934f`; hardware revalidation of the corrected firmware
> via `revalidate-after-fix.sh` is **PENDING**.

Test-only flags `CONFIG_DEVICESDK_FAULT_INJECT_*` (C61 only, default off) are
rejected by `scripts/check-sdkconfig.py`; host tests in
`test/test_flash_guard.py` prove the guard.

| Scenario | Observed |
| --- | --- |
| panic in PENDING_VERIFY (build 201) | `ota_1` state=1 `rollback_possible=1`; `abort()` before WS; reset reason `panic`; bootloader booted `ota_0` build 102, floor 0; server `rolled_back/rollback_detected`; 22.5 s |
| task WDT in PENDING_VERIFY (build 202) | `ota_1` state=1; busy spin; `task_wdt` triggered after ~4.6 s; reset reason `task_wdt`; bootloader rolled back to build 102, floor 0; server `rolled_back`; 27.9 s |
| panic after mark_valid (build 203) | `ota_commit` -> `mark_valid`, floor 203, `ota_result` sent; panic 1 s later restarted same `ota_1` state=2 VALID; floor 203; one commit; no second panic; server `committed`; 30.0 s |
| 10-minute timer combination | after the post-commit panic, build 203 stayed connected 641 s without reset/rollback; no `OTA commit timeout`; pending timer is disarmed by `mark_valid` |
| guard | `check-sdkconfig.py` rejects each boolean flag and non-zero delay on 4 MB/8 MB; `build-variants.sh` also rejects `FAULT_INJECT` strings in the client binary; host tests pass |

OTA state after rollbacks: entry 0 `VALID`, entry 1 `ERASED` (bootloader
restored the prior entry; no INVALID partition left). The fault delay hook
`CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS` widened the pre-`esp_ota_end` and
post-`set_boot` windows to 2 s for the reset tests.

## Task C — detached TLS/WSS soak

- Detached local user unit running the soak driver: 12 h, 30 s cycle,
  image build 200 with `CONFIG_DEVICESDK_HEARTBEAT_INTERVAL_S=30`.
- State directory: a machine-local directory outside the repository (resumable
  `state.json` deadline/counters, `metrics.csv` per cycle, `soak.log`,
  `uart.log`).
- Test server on the device-facing test port already allowed by the firewall,
  with `TLS_ROTATION_INTERVAL_MS=300000`. The interval checks the disk leaf; a
  machine-local trigger renews the leaf on disk every 30 min, after which the
  next 5 min tick restarts the listener, drops the WebSocket and the device
  reconnects with the new leaf. First forced rotation (17:29:54Z): device
  reconnected ~2.2 s later with the pinned CA.
- Resume/read commands are in the machine-local notes outside the repo.

## Task D — physical power cut: NOT tested

No controllable physical power switch on the bench. Firmware assumptions are
documented in `firmware/esp32/RESILIENCE.md`: otadata CRC'd entries, switch
only after `esp_ota_end`, nonce/floor NVS commit before `set_boot`, NVS
journal/CRC and config-store rollback; power-cut during flash erase/program or
NVS commit remains unverified.

## Server-only test hooks added (reported)

- `apps/server/src/runtime/deviceSession.ts`: rollback inference for stale
  `downloading`/`verifying` attempts after 10 s quiet from `updated_at`, 2 s
  grace for fresh offers, and revival of a `rolled_back` attempt to `verifying`
  with `ota_commit` when the target build reconnects within the TTL.
- `apps/server/src/endpoints/devices/downloadOta.ts`: test-only
  `DEVICESDK_OTA_TEST_RESPONSE_DELAY_MS` (only `NODE_ENV=test`), default off,
  120 s ceiling, body remains fixed `Content-Length`.
- `apps/server/tests/e2e/ota.test.ts`: tests for spurious handshake, stale
  downloading/verifying cleanup, real `ota_result` overriding inferred
  rollback, revival and TTL expiry, plus the response-delay helper test.
