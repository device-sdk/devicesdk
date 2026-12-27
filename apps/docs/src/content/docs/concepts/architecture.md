---
title: Platform Architecture
description: How a DeviceSDK server, its boards, scripts, database and dashboard fit together - what runs where, what happens on a deploy, on an error and when the network fails.
sidebar:
  order: 8
---

DeviceSDK is one server that you run at home, and boards that connect to it. This page explains what runs where. You do not need it to write a script.

```
  Board                      Your server (one process, port 8080)
┌──────────┐   WebSocket   ┌───────────────────────────────────────┐
│ Firmware │ ◄───────────► │ Device session ◄──► Your script       │
│ (pins)   │   over TLS    │      │              (its own thread)  │
└──────────┘               │      ▼                                │
                           │ SQLite: logs, state, KV, versions     │
  Dashboard, CLI,  ──────► │ REST API, live events, MCP            │
  Home Assistant           └───────────────────────────────────────┘
```

## The parts

- **Firmware** runs on the board. It is the same for everyone: it connects, does commands and reports events. You do not write it. Boards can also connect with [MQTT](/guides/mqtt/).
- **The script** is your code. It runs on the server, in a thread of its own for each device.
- **The server** keeps the connections, runs the scripts and saves the data. It also serves the dashboard, the REST API (documented at `/api-docs` on your server) and the [MCP endpoint](/mcp/) for AI agents.

Nothing runs in a cloud, and the server sends no telemetry. It uses the internet to download firmware releases from GitHub, and for what you configure or your scripts call.

## Where the data is

Everything is in one directory, `DATA_DIR` (`/data` in Docker):

| Path | Content |
|---|---|
| `devicesdk.sqlite` | Accounts, projects, devices, logs, state, KV |
| `scripts/` | The deployed versions of your scripts |
| `firmwares/` | Firmware downloaded from GitHub |
| `tls/` | The certificates of the server |

[Self-hosting](/guides/self-hosting/#backup-and-restore) explains how to back it up.

## From an event to a command

1. A button changes a pin. The board sends `gpio_state_changed`.
2. The server saves nothing yet: it passes the event to live watchers, such as the dashboard, and to `onMessage` of the script.
3. The script calls `this.env.DEVICE.setGpioState(5, "high")`.
4. The server sends the command to the board, as JSON:

```json
{
  "id": "0b0f6c1e-6c55-4a53-9a55-1f6f0e2f7d10",
  "type": "set_gpio_state",
  "payload": { "pin": 5, "state": "high" }
}
```

5. The board sets the pin and answers with the same `id`.

This all happens on your network, so it does not depend on your internet connection.

## When you deploy

1. The CLI makes one JavaScript file per device and sends it to the server. The dashboard editor sends the text of the script.
2. The server saves it as a new [version](/concepts/versioning/) and makes it the current one.
3. If the board is connected, the server restarts it. It connects again and the new version runs.
4. The version is on trial for one minute. If it fails, the server goes back to the last one that worked.

A board that was offline gets the new version when it connects.

## When a script blocks or crashes

- An error in a hook, a timer or a promise goes to the device log, and the script keeps running.
- A script that blocks its thread for 10 seconds, for example in a loop that never ends, is stopped. So is one that calls `process.exit()`. The server logs the error, waits a second and starts the script again with `onDeviceConnect`. The wait doubles each time, up to 5 minutes.
- Meanwhile the other devices are not affected, and commands from the dashboard, the API and MCP still reach this device.

Change the 10 seconds with [`SCRIPT_BLOCK_TIMEOUT_MS`](/guides/self-hosting/#environment-variables).

## When the network or the server fails

The board connects again by itself. Until then:

- Its outputs keep their last state, unless you set a [fail-safe](/concepts/device-api/#fail-safe-outputs).
- It goes on with its [local rules](/guides/local-rules/).
- It keeps its [offline readings](/guides/offline-readings/) and sends them later.
- Events of the board are lost, except the pulses of [counters](/concepts/device-api/#counters).
- Commands fail in the script. They are not saved for later.
- [Crons](/concepts/cron-scheduling/) that come due are skipped.

## Between devices

Scripts of the same project can [call each other](/guides/inter-device-communication/). The call goes from one script to the other inside the server. The boards never talk to each other, so a call works even while the other board is offline, as long as the method does not need it.

## Security

- **Encrypted by default.** The server makes its own certificate authority. The firmware that you download contains it, and the board connects only to a server with a certificate from it.
- **Each board has its own token**, which opens the connection of that device and nothing else.
- **Scripts are trusted.** The threads protect the server from mistakes, not from bad intentions: a script can do what the server can do.
- **Firmware updates over Wi-Fi are signed.** ESP32 boards have them.

See [Security](/guides/security/) and [Authentication](/concepts/auth/).

## Limits

| Resource | Limit |
|---|---|
| Projects per account | 100 |
| Devices per project | 100 |
| Versions kept per device | 20 |
| Size of a script | 1 MiB |
| Environment variables per project | 200 |
| API tokens per account | 100 |

## Related

- [Device entrypoints](/concepts/entrypoints/) - how a script works
- [Self-hosting](/guides/self-hosting/) - install and configure the server
