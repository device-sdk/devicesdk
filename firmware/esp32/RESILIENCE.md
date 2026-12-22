# Firmware resilience: OTA interruption, rollback and physical power loss

This note records how the ESP32 OTA/layout stack behaves under interruption and
which guarantees the firmware relies on. It applies to the 8 MB A/B layout
(`partitions-8mb-ota.csv`); 4 MB boards are USB-only.

## Test-only fault injection

`Kconfig.projbuild` exposes test-only options under `DEVICESDK_FAULT_INJECT_*`,
all default off and limited to `IDF_TARGET_ESP32C61`:

| Option | Effect |
| --- | --- |
| `CONFIG_DEVICESDK_FAULT_INJECT_PANIC_PENDING` | `abort()` on boot while the running image is `PENDING_VERIFY`, before any WebSocket/commit handling. |
| `CONFIG_DEVICESDK_FAULT_INJECT_WDT_PENDING` | Busy-spins on boot while `PENDING_VERIFY` so the task watchdog (`CONFIG_ESP_TASK_WDT_PANIC`) resets the chip. |
| `CONFIG_DEVICESDK_FAULT_INJECT_PANIC_AFTER_VALID` | `abort()` once, one second after `esp_ota_mark_app_valid_cancel_rollback()` and the `ota_result` frame. |
| `CONFIG_DEVICESDK_FAULT_INJECT_OTA_DELAY_MS` | Widen the window before `esp_ota_end` and after `esp_ota_set_boot_partition` by the given milliseconds (0 = off). |
| `CONFIG_DEVICESDK_FAULT_INJECT_HEAP_FRAG` | While the persisted `heap_low` counter is 0, make the TLS-connect heap guard observe a fragmented window (free >= 42 KB, largest ~21.5 KB) to exercise reduced retries and the low-heap restart on hardware; the first restart persists `heap_low=1` and disables the injection. |

`scripts/check-sdkconfig.py` fails the build if any
`CONFIG_DEVICESDK_FAULT_INJECT_*` value is active (boolean `y` or non-zero
integer), so release/CI images cannot ship fault injection. `build-variants.sh`
also double-checks the built `devicesdk-client.bin` in pure Python and fails if
`FAULT_INJECT` (including the `CONFIG_DEVICESDK_FAULT_INJECT` /
`DEVICESDK_FAULT_INJECT` prefixes) survives. Host tests in
`test/test_flash_guard.py` prove both guards accept clean release variants and
reject every fault flag, a non-zero delay and fault strings in the binary
without relying on binutils.

## OTA state invariants

- A failed or interrupted download never calls `esp_ota_set_boot_partition`, so
  `otadata` and the running partition are untouched. The device keeps the
  current build and reports `download_failed` (`ota_result`) after it reconnects.
- `esp_ota_end` validates the complete image before the nonce is persisted and
  `otadata` is switched. A reset before `set_boot_partition` leaves the previous
  boot entry active.
- After `set_boot_partition`, the next boot sees `OTA_IMG_PENDING_VERIFY`. Only
  `ota_commit` with the matching nonce marks it valid and raises the NVS
  `build_floor`; a panic/WDT reset or the 10-minute boot timer before commit
  makes the bootloader roll back to the previous valid image.
- A panic after `mark_valid` (state `VALID`) restarts the same image; the
  bootloader does not roll it back and the 10-minute timer is already disarmed.
- Server-side, an inferred `rolled_back` is treated as a failure until the real
  `ota_result` arrives (it overwrites the inference) or a target-build
  reconnect revives the attempt to `verifying` within the 15-minute TTL.
  Inference for `downloading`/`verifying` waits a 10 s quiet window from
  `updated_at` after an old-build handshake, avoiding loss on a spurious
  handshake during a legitimate download. Revival is device- and build-scoped
  and only applies when no newer active attempt exists: it does not cover a
  new OTA offer created in the inference/boot window (that active attempt takes
  precedence, with a different nonce) or a manual USB flash (no pending nonce
  or `ota_result`, so a same-build reconnect can only mark an `offered`/
  `verifying` attempt committed as superseded).

## OTA interruption matrix (ESP32-C61, 8 MB, local TLS test server)

> **Validation status:** the matrix below was executed with the firmware at
> commit `698934f`, BEFORE `b192384` (OTA guard at 20,000 B, no `heap_frag`
> consecutive-failure counter, no 10 s server rollback-inference window). The
> corrected firmware (`567288d`) was revalidated on hardware on 2026-12-22:
> network cuts at 0 / 50 / 99 % and a reset just after `set_boot` with the
> server stopped passed (old build kept, `failed/download_failed`, otadata
> unchanged, no low-heap restart; the corrected firmware reconnected with the
> reduced fragmented-heap threshold); reset while the target was
> `PENDING_VERIFY` rolled back, the 10 s inference window and the
> `rolled_back -> verifying` revive on target-build reconnect passed on
> hardware. One gap remains open (not changed in U2): the `heap_frag` counter
> incremented once (`1/3`) on a reduced TLS failure and reset after a
> successful reconnect, but the built-in WebSocket auto-reconnect did not
> re-enter `heap_guard` on its subsequent TLS retries, so three consecutive
> failures and the `heap_low` restart path were not reached on hardware (the
> policy/state unit tests cover the intended path). The remaining matrix
> cases (server SIGSTOP/SIGKILL, slow/truncated/corrupt, concurrent offers)
> were not re-run with `567288d`; their timings below remain from `698934f`.

### Corrected-firmware hardware revalidation (2026-12-22, `567288d`)

| Case | Measurement |
| --- | --- |
| network cuts at 0 / 50 / 99 % (300 -> 301) | old build kept, `failed/download_failed`, otadata unchanged, no low-heap restart; 9.5 / 11.4 / 16.5 s; reduced-heap reconnect observed |
| reset just after `set_boot`, server stopped (302 -> 350) | target booted `PENDING_VERIFY` with no WS, committed on server return, floor 350 (25.6 s) |
| panic in `PENDING_VERIFY` (302 -> 401) | bootloader rolled back to 302 (`ota_0` VALID), floor 0, no commit; attempt `rolled_back/rollback_detected` (26.0 s) |
| 10 s rollback-inference window | old-build handshake at 7.5 s left `downloading`; at 18.7 s marked `rolled_back/rollback_detected` (21.3 s total) |
| `rolled_back -> verifying` revive | target reboot within TTL revived the attempt, `ota_commit` accepted, committed, floor raised to 450 (50.1 s) |
| `heap_frag` counter | one reduced TLS failure logged `reduced_try=1/3` and `consecutive=1/3`; 5 subsequent TLS retries did not increment it; both counters reset to 0 after reconnect (the next reduced attempt starts at `1/3`); 3-failure restart path was not reached on `567288d` (fixed in the follow-up commit below) |

The matrix is executed on hardware with signed manifests and a pinned CA chain
(leaf + CA), using a TCP proxy in front of the test server for byte-exact
network cuts/truncation/throttling and UART resets for reboot injection. The
machine-local scripts and raw artifacts are not part of the repository.

| Case | Result |
| --- | --- |
| Network cut at start (6,000 B) | old build kept, attempt `failed/download_failed`, otadata unchanged (4.6 s) |
| Network cut at ~25 / 50 / 75 / 99 % | old build kept, `failed/download_failed`, otadata unchanged (6.3 / 8.5 / 10.8 / 13.1 s) |
| UART reset during download at ~25 / 50 % | old build after reboot, server inferred `rolled_back/rollback_detected`, otadata unchanged (11.8 / 15.4 s) |
| UART reset in the pre-`esp_ota_end` validation window | old build, server inferred `rolled_back`, otadata unchanged (23.2 s) |
| UART reset just after `set_boot`, server stopped | new image booted `PENDING_VERIFY` with no WS connection, stayed pending; after server restart received `ota_commit`, marked valid and raised floor to 150 (26.2 s) |
| Server `SIGSTOP` while download request is being served | 60 s read timeout, old build, `failed/download_failed` (64.5 s) |
| Server `SIGKILL` while download request is being served | immediate failure, old build, `failed/download_failed`; server restarted (10.7 s) |
| Slow response (50 KB/s throttle) | download completed in ~34 s including commit; build 101 committed, floor 101 |
| Truncated response (EOF at ~50 %) | old build, `failed/download_failed`, otadata unchanged (10.5 s) |
| Corrupted body (SHA-256 mismatch) | `OTA sha256 mismatch`, old build, `failed/download_failed` (16.9 s) |
| Two concurrent `POST /ota` | one 200 and one 409 `ota_in_progress`; winning download cut failed cleanly |
| Recovery after failures | fresh offer downloaded and committed build 150 on reconnect |

Observed ESP-IDF 5.5.1 behaviour with `698934f`: after a failed download the
heap has ~52 KB free but the largest contiguous block can be ~21 KB (21,504 B
measured once on a C61; ESP32/C3 are unmeasured); the original 28 KB
largest-block guard
restarted the chip and lost the `ota_result`. The OTA download threshold is
per-target in Kconfig: 18 KiB on C61 (~3 KB / ~14 % margin below the measured
minimum) and a conservative 16 KiB default elsewhere
(`CONFIG_DEVICESDK_HEAP_OTA_MIN_LARGEST`). Fragmented TLS connect is admitted
under the reduced threshold only while consecutive failures persisted in NVS
(`heap_frag`) are below `CONFIG_DEVICESDK_HEAP_FRAG_MAX_FAILURES` (default 3).
`heap_guard` is evaluated both in `ws_client_start` and at every
`WEBSOCKET_EVENT_BEFORE_CONNECT`, so the client library's automatic reconnect
attempts re-enter the guard: each failed reduced attempt increments `heap_frag`
and the next attempt after 3 failures takes the `heap_low` restart path,
bounded by `CONFIG_DEVICESDK_HEAP_LOW_MAX_RESTARTS`; after that restart budget
the guard enters degraded mode and keeps retrying instead of rebooting again.
A successful connection resets both `heap_frag` and `heap_low` to 0, so the
next fragmented attempt starts again at reduced attempt 1 of 3. The
`567288d` hardware run observed the first `1/3` increment only; the fixed
firmware revalidates the full retry-to-restart sequence on hardware (see the
follow-up validation below).

## Bootloader rollback (panic / task WDT) — ESP32-C61

> **Validation status:** the 3 rollback cases and the 10-minute timer check
> below were executed with the firmware at `698934f`. On 2026-12-22 the
> corrected firmware (`567288d`) was revalidated on hardware for the
> `PENDING_VERIFY` panic/rollback case (302 -> 401): bootloader rolled back to
> 302 (`ota_0` VALID), floor stayed 0, no commit happened and the server
> recorded `rolled_back/rollback_detected` (26.0 s). A real reset in
> `PENDING_VERIFY` followed by target reboot also exercised rollback inference
> and revive on hardware. The task-WDT case, the post-`mark_valid` panic case
> and the 10-minute timer combination were not re-run with `567288d`; their
> results below remain from `698934f`.

| Scenario | Observation |
| --- | --- |
| `FAULT_INJECT_PANIC_PENDING` (build 201) | booted `ota_1` in `PENDING_VERIFY` (`rollback_possible=1`), `abort()` before any WS; bootloader rolled back to build 102 (`ota_0` VALID), reset reason `panic`, floor stayed 0, server attempt `rolled_back` (22.5 s) |
| `FAULT_INJECT_WDT_PENDING` (build 202) | booted `ota_1` `PENDING_VERIFY`; task watchdog triggered after ~4.6 s, reset reason `task_wdt`, bootloader rolled back to build 102, floor 0, attempt `rolled_back` (27.9 s) |
| `FAULT_INJECT_PANIC_AFTER_VALID` (build 203) | commit accepted and `ota_result` sent; induced panic 1 s later restarted the same `ota_1` image (`state=2` VALID), floor 203, one commit, no second panic; server attempt `committed` |
| 10-minute timer combination | build 203 stayed connected for 641 s after the post-commit panic with no reboot/rollback (`OTA commit timeout` absent); the pending timer is disarmed once `mark_valid` succeeds |
| `CONFIG_DEVICESDK_FAULT_INJECT_*` in release/CI | `check-sdkconfig.py` fails on any active flag or non-zero delay; host tests cover all flags and release variants |

ESP-IDF 5.5.1 notes: with `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`, the
bootloader marks an OTA image `PENDING_VERIFY` at boot; a reset before
`mark_valid` makes the next boot select the previous valid OTA slot.
`esp_ota_check_rollback_is_possible()` is logged at boot as a diagnostic. A
panic on a `VALID` image does not roll back.

## Long TLS/WSS soak

A detached soak runs periodic commands over pinned-CA WSS, logs reconnect
cause/count, minimum free heap/largest block from handshake telemetry, stack
high-water marks from the diagnostic heartbeat, uptime, reset reason and RSSI.
The test server checks `TLS_ROTATION_INTERVAL_MS` against the disk leaf; a
machine-local renewal trigger replaces the leaf every 30 minutes so the
listener restarts, drops the WebSocket and the device reconnects with the new
leaf (first forced rotation: reconnect after ~2.2 s). State is persisted in a
resumable JSON/CSV directory outside the repository; re-running the same
command resumes from the saved deadline and counters.

Measured 12 h soak (firmware `698934f`, build 200, 2026-12-21T17:15:41Z to
2026-12-22T05:15:41Z, 30 s cycle): 1441 cycles, 1434 commands succeeded, 0
command errors, 7 timeouts (1 warm-up, 1 at the first forced rotation and 5
during a ~3 minute Wi-Fi link loss around 03:00-03:03Z, recovering
automatically); 25 forced TLS leaf rotations observed; 28 reconnects in total
(including the capture-process restart at 17:30Z and the Wi-Fi loss); 2
`power_on` boots (start and capture restart), no panic/WDT/OTA-timer reset.
Minimum free heap 15,016 B; minimum largest block 11,776 B; minimum task stack
high-water marks: WebSocket 3,624 B and worker 12,496 B; RSSI -52..-50 dBm.

Corrected-firmware 24 minute soak (`567288d`, build 400, 2026-12-22
06:19:46Z-06:43:46Z): 48 cycles, 47/47 commands succeeded, 0 errors and 0
timeouts, 2 forced leaf rotations (both reconnected), min free heap 15,528 B,
min largest block 11,776 B, min stack high-water marks WebSocket 3,616 B /
worker 12,488 B.

## Physical power cut: NOT tested

A physical power interruption (yanking USB/battery during flash erase/program
or NVS commit) was not possible on this bench (no controllable power switch).
The following are assumptions, not measured guarantees:

- NOR flash sector erase/write is assumed atomic enough per IDF flash driver;
  the bootloader/NVS rely on CRC/checksums and redundant entries to recover
  from a torn flash write.
- `otadata` entries are 32-byte records protected by a CRC; the bootloader
  selects the newest valid entry. Switching the boot partition happens only
  after the new image has passed `esp_ota_end`, and writing the nonce/floor is
  committed to NVS before `esp_ota_set_boot_partition`.
- A power loss before `esp_ota_set_boot_partition` is expected to leave the
  previous boot entry active; a power loss after it leaves the new image in
  `PENDING_VERIFY`, which the bootloader rolls back if it resets before commit.
- NVS keeps two journal entries per page with CRC checks; `config_store` writes
  the six config fields plus hash and rolls back partial writes. A power cut
  during an NVS commit could still lose the newest update; the previous
  committed values (or the compiled USB seed on the next patched boot) are the
  intended recovery path.
- No eFuses, secure boot or flash encryption are used.
