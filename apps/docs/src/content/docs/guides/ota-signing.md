---
title: OTA signing and trust keys
description: Understand the server-generated OTA signing keys, canonical manifests, trust history, attestation and backup rules
sidebar:
  order: 6
---

DeviceSDK signs OTA releases with an ECDSA P-256 key that lives on your server.
The device firmware pins the public keys in its NVS trust store; the USB
download patches the initial slots.

## Keys

On first boot the server creates:

- `.ota-signing-key` (PKCS#8, mode 0600): the active signing key.
- `.ota-signing-key.pub`: its SPKI public key.
- `.ota-signing-key.standby` plus `.standby.pub`: a cold standby pair.

`key_id` is the first 8 bytes of SHA-256 over the SPKI DER, hex encoded. Export
the standby private key once with `devicesdk ota export-standby`; it is
encrypted with your passphrase (scrypt + AES-256-GCM). The server does **not**
delete its copy until the CLI has written the file and proved it decrypts, then
confirms the export. The private key is removed only after that confirmation,
so a lost response or failed local write is repeatable. A rejected
confirmation returns `409` with `mismatch`, `expired`, `locked` or `no_pending`;
disk errors return `500` instead of being reported as a proof mismatch. Keep the exported blob
offline with the passphrase.

A backup that contains `.ota-signing-key` **must** be encrypted. After the
first boot creates signing keys, unencrypted backups fail with
`passphrase_required`; use `--passphrase-file`.

## Canonical documents

Signing reads a private 0600 snapshot of the cached artifact, hashes and
attests that copy, and signs its digest; concurrent signs for one target are
serialized. Builds older than the highest signed build are refused (roll
forward with a new build sequence).

`ota_manifest` and `trust_update` are signed as exact canonical JSON (fixed
field order, no extra fields, no whitespace). The signature is DER-encoded
ECDSA P-256/SHA-256. The shared vectors in
`firmware/esp32/test/vectors/ota_signing_vectors.json` are verified by both the
TypeScript tests and the host mbedTLS gtest.

## Admin flow

```bash
devicesdk ota keys
devicesdk ota export-standby --passphrase-file ~/.ota-pass --out ./standby.json
devicesdk ota sign esp32c61-8mb --build 42 --min-build 40 --file esp32c61-8mb-app.bin
devicesdk ota releases
devicesdk ota trust
```

Signing verifies the cached artifact's size and SHA-256, that `build` did not
jump more than +1000 over the highest signed build, and the GitHub build
attestation (`gh attestation verify` ≥ 2.49, pinned to
`.github/workflows/firmware-esp32.yml` on `refs/heads/main` (the release tag
`firmware-esp32@v*` is created by a later job in the same run), with a 60 s
timeout). It fails closed when the verifier is unavailable. The test command
override is ignored outside `NODE_ENV=test`.

Attestations are produced by `actions/attest-build-provenance` (pinned by
commit in the firmware workflow) in the build job. The release job publishes the
**same bytes** it downloads from that build artifact (sidecars and
`SHA256SUMS` included). **Releases published before that workflow change have
no attestation and cannot be signed**; rebuild/publish the firmware first.

## Installing (P3)

`POST /v1/projects/:project/ota` with `hardware` scope and `confirm:true`
validates the device's `ota` capability, 8 MB flash, `build_seq` and selects a
newer signed manifest. In this phase the server only returns the prepared plan;
the WebSocket transfer, nonce and rollback arrive in P3. The private key is
never returned by any endpoint or MCP tool.

Rotating the active signing key through a signed `trust_update` is a later
phase (P3). If the active key is not part of the latest trust document the
server keeps serving, but signing and OTA/ESP32 firmware routes answer
`503 ota_unavailable` until the key is restored or a trust_update includes it.
Unreadable or corrupt key files make startup fail loudly (the operator must
restore the encrypted backup). Pico/UF2 firmware downloads do not carry a
TRUST_BLOCK and are never blocked by the trust state.
