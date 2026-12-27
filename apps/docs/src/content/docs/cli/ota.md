---
title: devicesdk ota
description: "Sign firmware releases and update boards over the network with devicesdk ota: sign, update, status, plan, keys, trust, releases, export-standby"
sidebar:
  order: 999
---

`devicesdk ota` updates the firmware of your boards over the network. The ESP32, the ESP32-C3 and the Pico boards need firmware 1.1.0 for it.

For the usual steps, read [Updating firmware](/guides/updating-firmware/). To know how the signatures work, read [OTA signing and trust keys](/guides/ota-signing/).

## Usage

```bash
devicesdk ota status greenhouse                 # what each device runs
devicesdk ota sign esp32c61-8mb                 # once per release and chip
devicesdk ota update greenhouse sensor-1        # show the plan
devicesdk ota update greenhouse sensor-1 --yes  # do it
```

The project is an argument: these commands don't read `devicesdk.ts`. They all accept `--json`.

| Subcommand | Scope it needs |
|---|---|
| `ota status` | `read` |
| `ota update`, `ota plan` | `hardware`, or `admin` with `--build` |
| `ota sign`, `ota keys`, `ota trust`, `ota releases`, `ota export-standby` | `admin` |

## `ota status`

Show the firmware of each device in a project:

```bash
devicesdk ota status greenhouse
```

```
sensor-1  1.0.0+0000000001  update to 1.1.0+0000000002
pump      1.0.0+0000000001  unsupported
```

The state is `update to ...`, `up to date`, `updating to build ...`, `offline`, or `unsupported` for a board that only updates over USB. With `--json` the states are `update_available`, `up_to_date`, `updating`, `offline` and `unsupported`.

With a device, it shows the details of its last update:

```bash
devicesdk ota status greenhouse sensor-1
```

## `ota sign`

Sign the firmware release that the server has downloaded. Devices only install signed firmware:

```bash
devicesdk ota sign esp32c61-8mb
```

Each board has its own image: `esp32-4mb`, `esp32c3-4mb`, `esp32c61-8mb`, `esp32s3-4mb`, `pico-w` or `pico2-w`.

| Flag | Description |
|---|---|
| `--build <n>` | Build to sign. By default, the one the server has |
| `--file <path>` | Your own copy of the image, to sign only those exact bytes |
| `--min-build <n>` | Oldest build that can install this one |
| `--version <version>` | Version to sign, as `MAJOR.MINOR.PATCH+SSSSSSSSSS` |

The server first checks on GitHub that the official release workflow built the image, so it needs internet access. It refuses a build older than the highest one it signed.

## `ota update`

Update one device, or all the devices of a project, to the newest signed release. Without `--yes` it only shows the plan:

```bash
devicesdk ota update greenhouse sensor-1 --yes
devicesdk ota update greenhouse --yes
```

| Flag | Description |
|---|---|
| `--yes` | Send the update |
| `--dry-run` | Only show the plan, also with `--yes` |
| `--build <n>` | A specific signed build. Needs a device. A build that is not newer than the current one exits with code `2` |

In a project, the devices that are offline, up to date or USB-only are skipped, with the reason. The command returns when the update is sent: follow it with `ota status`.

## `ota plan`

Check whether one device can be updated, and to what. It does the same as `ota update` for one device, with `--confirm` in place of `--yes`:

```bash
devicesdk ota plan greenhouse sensor-1
devicesdk ota plan greenhouse sensor-1 --confirm
```

`--build <n>` selects a specific build.

## `ota keys`

Show the public keys the server signs with, the active and the standby one, and `trust_seq`, the number of the current list of trusted keys:

```bash
devicesdk ota keys
```

## `ota trust`

List the signed history of trusted keys:

```bash
devicesdk ota trust
```

## `ota releases`

List the firmware releases your server has signed:

```bash
devicesdk ota releases
```

## `ota export-standby`

Only for the [owner of the server](/guides/security/#account-model). Save the standby signing key in an encrypted file, to keep offline. Do it once:

```bash
devicesdk ota export-standby --passphrase-file ~/.ota-pass --out ./standby.json
```

The passphrase needs at least 12 characters. After the CLI checks that it can decrypt the file, the server deletes its copy of the key. Your file is then the only one: keep it with the passphrase. If something fails before that, run the command again.

## Firmware rollback

A device goes back to its previous firmware by itself when the new one doesn't connect to the server within about 10 minutes. You can't install an older build over the network: reflash [over USB](/cli/flash/) for that.

[`devicesdk rollback`](/cli/deploy/#rollback) is different: it changes the script, not the firmware.
