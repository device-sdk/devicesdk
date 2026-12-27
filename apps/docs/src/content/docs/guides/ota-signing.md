---
title: OTA signing and trust keys
description: "How DeviceSDK signs and verifies firmware updates: the keys on your server, build attestation, the steps of an install, and how to back up or recover the keys"
sidebar:
  order: 6
---

Devices only install firmware that your own server signed. This page explains the keys, what is checked, and how to keep the keys safe. To just update your devices, read [Updating firmware](/guides/updating-firmware/).

## The keys on your server

At its first start the server creates two ECDSA P-256 key pairs in its data directory:

| File | Purpose |
|---|---|
| `.ota-signing-key`, `.ota-signing-key.pub` | Active key: signs the releases |
| `.ota-signing-key.standby`, `.ota-signing-key.standby.pub` | Standby key: a reserve, in case you lose the active one |

When you flash a board over USB, the public keys are written to it. The device then rejects updates signed by any other key.

A key is identified by its `key_id`: the first 8 bytes of the SHA-256 of the public key, in hexadecimal. `devicesdk ota keys` shows both.

## Keep the keys safe

**Make encrypted backups.** A [backup](/cli/backup/) contains the signing keys, so the server refuses to make one without a passphrase.

**Move the standby key offline.** Only the [owner of the server](/guides/security/#account-model) can do it. Export it once, and keep the file with its passphrase in another place:

```bash
devicesdk ota export-standby --passphrase-file ~/.ota-pass --out ./standby.json
```

The server deletes its copy only after the CLI proves that it can decrypt the file. If the command fails before that, run it again.

## Sign a release

```bash
devicesdk ota sign esp32c61-8mb
devicesdk ota releases
```

The server signs the firmware image it downloaded, after these checks:

1. The size and the SHA-256 of the image are the expected ones.
2. The build is not older than the highest build it signed, and not more than 1000 above it.
3. GitHub has a build attestation for that image, issued to the workflow `firmware-esp32.yml` of DeviceSDK on the `main` branch. The server verifies it against the Sigstore root.

The server needs internet access for the third check, but no GitHub account. If GitHub or Sigstore don't answer, or the release has no attestation, nothing is signed.

The signature covers a small JSON document, the manifest: target, version, build, oldest build that can install it, size, SHA-256 and `key_id`.

## What happens in an install

1. The server sends a signed offer to the device. Each device has one update at a time: a second one fails with `ota_in_progress`. The offer is valid for 15 minutes.
2. The device disconnects and downloads the image over HTTPS. It only trusts the CA of your server. If the download is interrupted, it can request it again, up to 5 requests in total.
3. The device checks the signature, the SHA-256 and the build. It refuses a build that is not newer than its own.
4. It writes the image next to the current one and restarts.
5. When it connects again, the server confirms the update. Without this confirmation within about 10 minutes, or if the firmware crashes, the device goes back to the previous image.

Follow it with `devicesdk ota status <project> <device>`.

The Wi-Fi settings and the device token are not part of the image, so an update doesn't change them.

## Going back to older firmware

You can't install an older build over the network. Flash the board [over USB](/cli/flash/). [`devicesdk rollback`](/cli/deploy/#rollback) only changes the script.

## Problems with the keys

| Problem | What to do |
|---|---|
| Signing, and firmware downloads for an ESP32, answer `503 ota_unavailable` | The active key is not one the devices trust. Restore the right `.ota-signing-key` from a backup |
| The server doesn't start because a key file can't be read | Restore the data directory from an encrypted [backup](/guides/self-hosting/#backup-and-restore) |

A Pico can still be flashed over USB in the first case, but it can't update over the network until you flash it again with the right key.

**Limit:** there is no way yet to replace the active key or the CA on devices over the network. After you change one, flash the devices over USB. `devicesdk ota trust` shows the signed history of trusted keys.

## Related

- [`devicesdk ota`](/cli/ota/) - all the commands and flags
- [TLS with a pinned CA](/guides/self-hosting/#tls-with-a-pinned-ca) - the certificates that devices trust
