---
title: devicesdk logs
description: "Read the logs of a device or follow them live with devicesdk logs: --tail, --level, --lines and JSON output"
sidebar:
  order: 999
---

`devicesdk logs` shows what the script of a device printed with `console.*` and `persistLog`, and the errors it threw. The server keeps the last 24 hours, up to 1,000 lines per device.

## Usage

```bash
devicesdk logs                               # the only device of devicesdk.ts
devicesdk logs sensor-1                      # one device of devicesdk.ts
devicesdk logs greenhouse sensor-1           # project and device
devicesdk logs sensor-1 --level error
devicesdk logs sensor-1 --tail
```

Each line has the time, the level and the message:

```
14:03:22.518  [INFO]  reading 21.5
```

## Flags

| Flag | Description | Default |
|---|---|---|
| `-f, --tail` | Keep showing new lines | off |
| `-n, --lines <n>` | Lines to show first. The maximum is `100` | `50` |
| `--level <level>` | Only `log`, `info`, `warn`, `error` or `debug` | all |
| `-c, --config <path>` | Path of `devicesdk.ts` | [searched](/cli/#which-project-and-device-a-command-uses) |
| `--json` | Print [JSON](#json-output) | off |

## Tail Mode

`devicesdk logs --tail` streams device logs: it shows the last lines, then each new one as it arrives, until you press Ctrl-C.

If the connection drops, it reconnects after 1 to 30 seconds and gives up after 5 failed attempts. It stops at once when the login is not valid (401 or 403) or there are too many requests (429).

## JSON output

Without `--tail` you get one document:

```json
{
  "ok": true,
  "command": "logs",
  "data": {
    "projectId": "greenhouse",
    "deviceId": "sensor-1",
    "entries": [
      { "id": "...", "level": "error", "message": "Sensor not found", "created_at": 1765450000000 }
    ]
  }
}
```

With `--tail` you get one event per line. Lines from before the command started have `"replay": true`:

```json
{ "event": "log", "entry": { "id": "...", "level": "info", "message": "reading 21.5" }, "replay": true }
{ "event": "log", "entry": { "id": "...", "level": "info", "message": "reading 21.6" } }
{ "event": "stopped", "exitCode": 0 }
```

For example, print only the messages:

```bash
devicesdk logs sensor-1 --json | jq -r '.data.entries[].message'
```

An unknown `--level` exits with code `2`.

## Related

- [`devicesdk state`](/cli/state/) - the values a script publishes
- [Real-time watch](/guides/real-time-watch/) - the WebSocket that `--tail` uses
