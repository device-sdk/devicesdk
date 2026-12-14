---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/cli": patch
"@devicesdk/core": minor
"@devicesdk/docs": patch
---

Trust store, `cfg_hash` seeding and monotonic `build_seq` (P1b of plans/017).

- Firmware: the ESP32 image now carries a fixed `TRUST_BLOCK` placeholder with
  an invalid CRC, so booting an unpatched release/OTA image never overwrites
  NVS. The server patches it on USB download to a neutral inactive record
  (zero keys/CAs) with a valid CRC. The firmware loads the trust state from two
  CRC-protected NVS blobs (`trust_a`/`trust_b`), writes rotations into the slot
  with the lower `trust_seq` and commits before returning; a power cut leaves
  one valid copy. Seeding from the patched block is gated by a SHA-256 config
  hash and never lowers `trust_seq`; failed hash writes are capped at three
  boots and an identical store is not rewritten.
- 4 MB boards use a reduced trust-store profile (1 OTA key, 2 CAs <=1 KB) to
  fit the six NVS pages: the page/chunk model peaks at 3/6 pages including the
  GC reserve, while the full 2-key/3-CA store needs 5/6 and leaves no margin
  for chunk fragmentation. 8 MB boards keep the full profile. Boot uses
  heap-allocated decode buffers and frees them before Wi-Fi; only the active
  store stays resident (19,280 B less .bss on every target).
- `firmware/BUILD_SEQ` is appended to the firmware version as
  `MAJOR.MINOR.PATCH+SSSSSSSSSS` (e.g. `0.3.3+0000000042`); pre-release
  versions such as `0.3.3-rc.1` keep their package version without a build_seq
  suffix. The firmware reads it from `esp_app_get_description()` and CI rejects
  a value that did not advance past the last `firmware-esp32@v*` tag. The gate
  is two-mode: an untagged package version must advance; a re-run for a version
  whose tag already exists must match the BUILD_SEQ stored in that tag, so
  completing a partial release is not blocked. The NVS build floor and
  anti-downgrade policy are implemented and host-tested; they only advance on
  an OTA commit in P3.
- The download patcher refuses to rewrite a TRUST_BLOCK unless there is
  exactly one candidate and it is pristine (zero tail/CRC) or already the
  neutral record with a valid CRC; unrelated `TRST` byte sequences are an
  error, never an overwrite.
- Handshake: optional `build_seq`, `trust_seq`, `ota_key_ids[]` and `ca_ids[]`.
  The server parses each field in isolation (like `flash_size`/telemetry),
  exposes them in device status/diagnostics, and never rejects a handshake for
  a malformed or hostile value. Older firmware and older servers remain
  compatible.
- Tests/docs: host tests for CRC, A/B selection, equal/truncated sequences,
  the version parser, the anti-downgrade policy and fingerprint ids; NVS budget
  script; firmware and architecture notes.
