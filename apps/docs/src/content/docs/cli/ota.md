---
title: devicesdk ota
description: Sign firmware releases, inspect OTA trust and send signed OTA offers to ESP32 8 MB devices
sidebar:
  order: 999
---

`devicesdk ota` manages signed firmware updates (OTA) for ESP32 boards with an 8 MB flash layout (`ota_0`/`ota_1`). Pico and 4 MB ESP32 boards are USB-only and never advertise the `ota` capability. The design, keys and rotation limits are covered in [OTA signing and trust keys](/guides/ota-signing/) and [self-hosting → over-the-air updates](/guides/self-hosting/#over-the-air-updates).

All subcommands accept `--json` and emit the standard CLI envelope. Server routes are `admin` (keys, trust, releases, signing, standby export) except `ota update`/`ota plan`/`ota status`, which use `hardware` for the offer and `read` for status; an explicit `--build` requires `admin`.

## `ota keys`

List the active and standby OTA signing public keys (`key_id`, `public_pem`) and the current `trust_seq`; private keys are never returned.

```bash
devicesdk ota keys
devicesdk ota keys --json
```

## `ota trust`

List the signed `trust_update` history (exact canonical document, signature and `trust_seq`).

## `ota releases`

List signed OTA manifests (target, build, min build, sha256, size, key id and signature).

## `ota sign`

Sign the firmware release in the server's cache, so devices accept it:

```bash
devicesdk ota sign esp32c61-8mb
```

The build number and digest come from the cached image. To sign only the exact bytes you reviewed, pass your own copy, and optionally a minimum build:

```bash
devicesdk ota sign esp32c61-8mb --build 42 --min-build 40 --file esp32c61-8mb-app.bin
```

The server verifies the artifact's size and SHA-256, refuses downgrades or jumps over +1000 over the highest signed build, requires a GitHub build attestation for the release workflow on `main`, and signs the canonical manifest with the active ECDSA P-256 key. Without attestation the command fails closed.

## `ota export-standby`

Export the standby private signing key once, encrypted with scrypt/AES-256-GCM:

```bash
devicesdk ota export-standby --passphrase-file ~/.ota-pass --out ./standby.json
```

The CLI writes the blob with mode `0600`, proves it decrypts and only then confirms the export so the server deletes its copy. Keep the file offline with the passphrase; a lost response or failed local write is repeatable.

## `ota update`

Validate a newer signed release for one connected 8 MB device and send the signed OTA offer. It is a dry run unless `--yes` is passed:

```bash
devicesdk ota update my-project sensor-1
devicesdk ota update my-project sensor-1 --yes
devicesdk ota update my-project sensor-1 --build 43 --yes --json
```

Leave the device out to update the whole project. Devices that are offline, up to date or USB-only are skipped and listed with the reason:

```bash
devicesdk ota update my-project
devicesdk ota update my-project --yes
```

The device closes its WebSocket, downloads the signed image over HTTPS with its pinned CA and device token, verifies the manifest/signature, SHA-256, build and anti-downgrade checks, writes the inactive slot and reboots. On reconnect the server sends `ota_commit`; without a commit within about 10 minutes of boot the firmware rolls back to the previous slot. OTA only moves forward: an explicit `--build` at or below the running build is refused.

## `ota status`

Show the latest OTA attempt for one device (target, build, status, bytes served, result code and timestamps):

```bash
devicesdk ota status my-project sensor-1
```

Without a device, it lists the running firmware and the available update of every device in the project:

```bash
devicesdk ota status my-project
```

## `ota plan`

Validate and prepare an OTA install. Without `--confirm` it is a dry run; `--confirm` sends the signed offer (like `ota update --yes`, with explicit `--build` requiring `admin`):

```bash
devicesdk ota plan my-project sensor-1
devicesdk ota plan my-project sensor-1 --confirm
```

## Rollback: script vs firmware

- **Script rollback** (`devicesdk rollback <device>`) activates an older deployed script version; it does not change firmware.
- **Firmware OTA rollback** is automatic: a new image boots in `PENDING_VERIFY` and rolls back to the previous firmware slot if the server does not confirm it within about 10 minutes. There is no OTA downgrade to an older signed build; to go back to older firmware, sign a new build with a higher build sequence (roll-forward) or reflash over USB.

## Related

- [Updating firmware](/guides/updating-firmware/)
- [OTA signing and trust keys](/guides/ota-signing/)
- [Self-hosting: OTA updates](/guides/self-hosting/#over-the-air-updates)
- [CLI command index](/cli/)
