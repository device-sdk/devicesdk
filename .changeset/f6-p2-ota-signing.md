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
  encrypted with scrypt/AES-256-GCM and is then deleted from DATA_DIR.
- Canonical JSON (`format`/`type`/fixed field order) and DER ECDSA signatures
  for `ota_manifest` and `trust_update`; signing refuses size/sha256
  mismatches, +1000 build jumps, bad versions and duplicate bytes, and requires
  a GitHub build attestation via `gh attestation verify` (configurable hook,
  fail-closed).
- Admin API (scope `admin`, rate-limited, audited): list public keys, export
  standby, sign release, list signed manifests and trust history. Backups that
  contain signing keys now require a passphrase. MCP tools and `devicesdk ota`
  subcommands mirror the surface; private keys are never returned.
- Device `POST /ota` (scope `hardware` + confirm) validates the `ota`
  capability, 8 MB flash and current build, selects a signed manifest and
  returns a plan without sending it (P3 performs the transfer).
- USB firmware downloads patch TRUST_BLOCK with the active+standby key slots
  and current trust_seq instead of the neutral placeholder.
- Shared Node/mbedTLS vectors cover both canonical documents; host gtest
  verifies them with mbedTLS and rejects type/field/signature mutations.
