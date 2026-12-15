---
"@devicesdk/firmware-esp32": minor
"@devicesdk/server": minor
"@devicesdk/cli": minor
"@devicesdk/core": patch
"@devicesdk/docs": patch
---

OTA signing keys, canonical manifests and trust history (P2 of plans/017).

- Server: generates an active + standby ECDSA P-256 pair on first boot
  (`.ota-signing-key`, 0600) and persists the signed initial `trust_update`
  (`trust_seq=1`, both public keys, no CAs until P4). `key_id` is the first 8
  bytes of SHA-256(SPKI DER). The standby private key can be exported once
  encrypted with scrypt/AES-256-GCM; the server deletes its copy only after the
  client writes and decrypts the blob and confirms with a hash of the decrypted
  PEM, so a lost response is repeatable; pending state expires after 15 min and
  five failed proofs; confirm responses keep the real `mismatch`/`expired`/
  `locked`/`no_pending` code and map disk errors to 500. Key files are written
  atomically (0600) and loaded with mode/owner checks; unreadable keys fail
  startup, while OTA routes answer 503 and Pico/UF2 downloads keep working.
- Canonical JSON (`format`/`type`/fixed field order) and DER ECDSA signatures
  for `ota_manifest` and `trust_update`; signing refuses size/sha256
  mismatches, downgrades, +1000 build jumps, bad versions and duplicate bytes,
  serializes concurrent signs per target, and requires a GitHub build
  attestation on a private 0600 snapshot of the artifact, pinned to the release
  workflow/ref with a 60 s timeout (`gh attestation verify`; the test seam is
  ignored outside NODE_ENV=test). The firmware workflow now emits
  `actions/attest-build-provenance` (pinned by commit) for the merged/app
  binaries; the release publishes those same artifact bytes; firmware releases
  published before this change have no attestation, so they cannot be signed
  until rebuilt and republished.
- Admin API (scope `admin`, rate-limited, audited): list public keys, export +
  confirm standby, sign release, list signed manifests and trust history.
  Backups that contain signing keys now require a passphrase; this is a
  deliberate break after the first boot with keys. Rotation of the active key
  via trust_update is deferred to P3. MCP tools and `devicesdk ota`
  subcommands mirror the surface; private keys are never returned.
- Device `POST /ota` (scope `hardware` + confirm) validates the `ota`
  capability, 8 MB flash and current build, selects a signed manifest and
  returns a plan without sending it (P3 performs the transfer).
- USB firmware downloads patch TRUST_BLOCK with the active+standby key slots
  and current trust_seq instead of the neutral placeholder; the OTA guard runs
  only for ESP32 images so a broken trust state never blocks Pico/UF2.
- Shared Node/mbedTLS vectors cover both canonical documents; host gtest
  verifies them with mbedTLS and rejects type/field/signature mutations.
