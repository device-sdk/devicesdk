---
title: devicesdk status
description: Check the connection status of devices in your project
sidebar:
  order: 999
---


## Usage

```bash
devicesdk status [flags]
```

## Flags

- `--device <name>` - Show status for a specific device only
- `--project <id>` - Project ID (overrides config file)
- `--config <path>` - Path to config file (default: `devicesdk.ts`)

## Description

The `status` command shows the live connection status of all devices in your project. For each device it displays:

- **DEVICE** - the device slug
- **STATUS** - `● online`, `○ offline`, or `⚠ error` (status fetch failed)
- **VERSION** - the first 8 characters of the deployed script version ID
- **FIRMWARE** - the firmware version reported by the device, with the device type in parentheses (e.g. `0.4.0 (pico-w)`), or `unknown` until the device completes the capabilities handshake (older firmware is rejected on connect and must be reflashed)
- **LAST SEEN** - how long ago the device last connected (or "never" if it has never connected)

When the device's script has thrown an error, a **Last error** block is printed
after the table with the error kind (`onMessage`, `onCron`, `load`, `rpc`, ...),
how long ago it happened and the sanitized message with up to five stack frames.
The same value is available as `last_error` from `GET /status` and in the
`--json` output (`devices[].lastError`).

When a deploy failed right away and the server
went back to the previous version, the output says so (`devices[].rollback` in `--json`), see
[Automatic rollback](/concepts/versioning/#automatic).

Device status is read in real time from your server - there is no caching.

## Examples

Show status of all devices in the current project:
```bash
devicesdk status
```

Show status for a specific device:
```bash
devicesdk status --device temperature-sensor
```

Show status for a project not in your config file:
```bash
devicesdk status --project my-project-id
```

## Example Output

```
Project: my-project

  DEVICE               STATUS     VERSION   FIRMWARE        LAST SEEN
  ─────────────────────────────────────────────────────────────────────
  temperature-sensor   ● online   a1b2c3d4  0.2.0 (pico-w)  connected 2m ago
  humidity-sensor      ○ offline  a1b2c3d4  0.2.0 (pico-w)  5h ago
  door-sensor          ○ offline  -         unknown         never
```

## Exit Codes

- `0` - success (even if all devices are offline)
- `1` - project not found, device not found, or authentication error
