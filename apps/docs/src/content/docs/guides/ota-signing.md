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
encrypted with your passphrase (scrypt + AES-256-GCM) and deleted from
`DATA_DIR`. Keep it offline with the passphrase.

A backup that contains `.ota-signing-key` **must** be encrypted. The server
refuses an unencrypted backup with `passphrase_required`.

## Canonical documents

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
attestation (`gh attestation verify`, overridable with
`DEVICESDK_OTA_ATTESTATION_CMD`). It fails closed when the verifier is
unavailable.

## Installing (P3)

`POST /v1/projects/:project/ota` with `hardware` scope and `confirm:true`
validates the device's `ota` capability, 8 MB flash, `build_seq` and selects a
newer signed manifest. In this phase the server only returns the prepared plan;
the WebSocket transfer, nonce and rollback arrive in P3. The private key is
never returned by any endpoint or MCP tool.
