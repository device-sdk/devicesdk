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
- `.ota-signing-key.standby` plus `.ota-signing-key.standby.pub`: a cold standby pair.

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
first boot creates signing keys, unencrypted backups fail with 400
`passphrase_required`; use `--passphrase-file` (or the REST `passphrase`
field). The backup also carries the TLS CA/leaf material under `tls/` and the
SQLite trust/OTA history. Restore is offline on the server host (`bun run restore`).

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
devicesdk ota sign esp32c61-8mb
devicesdk ota releases
devicesdk ota trust
```

Signing verifies the cached artifact's size and SHA-256, that `build` did not
jump more than +1000 over the highest signed build, and the GitHub build
attestation: it must have been issued to `.github/workflows/firmware-esp32.yml`
on `refs/heads/main` (the release tag `firmware-esp32@v*` is created by a later
job in the same run). The server fetches the attestation from GitHub and checks
it against the Sigstore trust root itself, so it needs internet access to sign
but no `gh` and no GitHub account. It fails closed when GitHub or Sigstore
cannot be reached.

Attestations are produced by `actions/attest-build-provenance` (pinned by
commit in the firmware workflow) in the build job. The release job publishes the
**same bytes** it downloads from that build artifact (sidecars and
`SHA256SUMS` included). **Releases published before that workflow change have
no attestation and cannot be signed**; rebuild/publish the firmware first.

## Installing (OTA)

For the everyday steps, see [Updating firmware](/guides/updating-firmware/).

OTA is available only on **ESP32 boards with the 8 MB A/B layout** (`ota_0`/`ota_1`).
4 MB ESP32 boards and Pico are USB-only (`devicesdk flash`) and never advertise the
`ota` capability. The device must include the pinned-CA trust store and its config
in NVS (seeded by a current USB firmware image); OTA images are unpatched release
artifacts and never overwrite NVS config.

1. Publish a firmware release with a higher `BUILD_SEQ` and its GitHub build
   attestation (the firmware workflow on `refs/heads/main`). Releases without
   attestation cannot be signed.
2. Sign the cached app image:
   `devicesdk ota sign esp32c61-8mb`
   (admin; checks size, SHA-256, build limits and attestation; signs the canonical
   manifest with the active ECDSA P-256 key).
3. `devicesdk ota update <project> [device]` is a dry run. Add `--yes` (hardware
   scope + `confirm:true`; an explicit `--build` requires admin) to send a signed
   `ota_begin` offer. The server validates the `ota` capability and 8 MB flash,
   selects a signed manifest newer than `build_seq` and `>= min_build`, and records
   one active attempt (15-minute TTL; one per device, a second gets `409
   ota_in_progress`).
4. The device closes its WebSocket, downloads the app over HTTPS using its pinned
   CA, device token and `X-OTA-Nonce`, verifies signature, SHA-256, image
   `build_seq` and anti-downgrade/min_build checks, writes the inactive slot and
   reboots. A dropped download can retry the same nonce up to five requests while
   the attempt is active.
5. On reconnect the server sends `ota_commit` (bound to the nonce); the device
   marks the image valid and raises its build floor. Without a commit within about
   10 minutes of boot it rolls back to the previous slot, even when it never
   obtained an IP or never connected; a panicking image is rolled back by the
   bootloader. Track the attempt with
   `devicesdk ota status <project> <device>` (or `devicesdk_device_ota_status`).

There is no OTA downgrade: sign a new build with a higher `build_seq`
(roll-forward) or reflash over USB. **Script rollback** is separate:
`devicesdk rollback <device>` activates an older deployed script version on the
current firmware.

Trust/CA rotation: the signed `trust_update` history is listed by
`devicesdk ota trust` and the trust block is patched into USB firmware images;
online rotation of the active signing key or CA through `trust_update` is not yet
wired end to end in this release (see `plans/016-agent-first-revamp.md` remaining
work). If the active key is not part of the latest trust document, signing and
OTA/ESP32 firmware routes answer `503 ota_unavailable` until the matching
`.ota-signing-key` is restored from its encrypted backup/standby or a trust
document includes it. Unreadable or corrupt key files make startup fail loudly
(restore from the encrypted backup). Pico/UF2 firmware downloads do not carry a
`TRUST_BLOCK` and are never blocked by the trust state.
