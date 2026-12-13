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
  hash and never lowers `trust_seq`.
- 4 MB boards use a reduced trust-store profile (1 OTA key, 2 CAs <=1 KB) to
  stay at 27% of the 24 KB NVS partition; the full 2-key/3-CA store would use
  60%. 8 MB boards keep the full profile.
- `firmware/BUILD_SEQ` is appended to the firmware version as
  `MAJOR.MINOR.PATCH+SSSSSSSSSS`; the firmware reads it from
  `esp_app_get_description()` and CI rejects a value that did not advance past
  the last `firmware-esp32@v*` tag. The NVS build floor and anti-downgrade
  policy are implemented and host-tested; they only advance on an OTA commit
  in P3.
- Handshake: optional `build_seq`, `trust_seq`, `ota_key_ids[]` and `ca_ids[]`.
  The server parses each field in isolation (like `flash_size`/telemetry),
  exposes them in device status/diagnostics, and never rejects a handshake for
  a malformed or hostile value. Older firmware and older servers remain
  compatible.
- Tests/docs: host tests for CRC, A/B selection, equal/truncated sequences,
  the version parser, the anti-downgrade policy and fingerprint ids; NVS budget
  script; firmware and architecture notes.
