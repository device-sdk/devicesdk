---
title: devicesdk status
description: "See which devices are online, asleep or offline with devicesdk status, with their script version, firmware, last error and automatic rollback"
sidebar:
  order: 999
---

`devicesdk status` shows the state of the devices of a project at this moment. Run it after a flash or a deploy, or when a device doesn't do what you expect.

## Usage

```bash
devicesdk status
devicesdk status --device sensor-1
```

```
Project: greenhouse

  DEVICE    STATUS      VERSION     FIRMWARE         LAST SEEN
  ────────────────────────────────────────────────────────────
  sensor-1  ● online   a1b2c3d4   1.0.0 (esp32)    connected 2m ago
  pump      ○ offline  a1b2c3d4   1.0.0 (pico-w)   5h ago
```

## Flags

| Flag | Description |
|---|---|
| `-d, --device <id>` | Show only this one |
| `-p, --project <id>` | Project, instead of the one in `devicesdk.ts` |
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--json` | Print a [JSON document](#json-output) |

## What the columns mean

| Column | Meaning |
|---|---|
| STATUS | `● online`, `○ offline`, `◐ asleep` (in [deep sleep](/guides/battery/), with the time it wakes up), or `⚠ error` when the server could not tell |
| VERSION | First 8 characters of the script version, or `-` without a script |
| FIRMWARE | Firmware version and board type, or `unknown` until the device connects for the first time |
| LAST SEEN | When it last connected |

Below the table you see, for each device that has them:

- **Last error**: the last exception of the script, with the handler it came from and the first lines of the stack.
- **Rollback**: the version that failed right after its deploy, and why the server went back. See [automatic rollback](/concepts/versioning/#automatic).

## JSON output

```bash
devicesdk status --json | jq '.data.devices[] | select(.connected == false) | .deviceId'
```

`data` has `projectId` and `devices`. Each device has:

| Field | Description |
|---|---|
| `deviceId` | Device id |
| `connected` | `true` when it is online |
| `connectedSince`, `lastConnectedAt` | Times of the connection, or `null` |
| `sleepingUntil` | When it wakes up from deep sleep, or `null` |
| `currentVersionId` | Active script version, or `null` |
| `firmwareVersion`, `deviceType` | Reported by the board, or `null` |
| `lastError` | Last error of the script (`message`, `kind`, `at`), or `null` |
| `rollback` | Last automatic rollback, or `null` |
| `statusError` | `true` when the state of this device could not be read. The other values are then not valid |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | The state was read, even if every device is offline |
| `1` | The project doesn't exist, or the server could not be reached |
| `2` | The project has no such device |
| `3` | Not logged in |
| `4` | `devicesdk.ts` is missing or not valid, and there is no `--project` |

## Related

- [`devicesdk logs`](/cli/logs/) - what the script printed
- [Alerts](/guides/alerts/) - get a message when a device goes offline
