---
title: devicesdk logs
description: View and stream log output from a deployed device
sidebar:
  order: 999
---


# devicesdk logs

View logs from a deployed device, or continuously stream new entries as they arrive.

## Usage

```bash
devicesdk logs <project-id> <device-id> [options]
```

With one positional argument, `devicesdk logs <device-id>` reads the project id
from `devicesdk.ts`. With no positional arguments, it uses the project and
single device from `devicesdk.ts`.

## Arguments

| Argument | Description |
|---|---|
| `project-id` | Your project ID (optional when a `devicesdk.ts` config is present) |
| `device-id` | The device ID to fetch logs for (optional for single-device projects) |

## Options

| Option | Description |
|---|---|
| `-f, --tail` | Continuously stream new log entries (Ctrl-C to stop) |
| `-n, --lines <n>` | Number of lines to show initially (default: `50`, max: `100`) |
| `--level <level>` | Filter by severity: `log`, `info`, `warn`, `error`, `debug` |
| `--json` | Non-tail: single `{ ok, command, data }` envelope with `data.entries`. Tail: NDJSON events (`{"event":"log","entry":...}`), ending with a `stopped` event on Ctrl-C |

## Examples

**View the last 50 log lines:**
```bash
devicesdk logs my-project my-device
```

**Stream logs in real time:**
```bash
devicesdk logs my-project my-device --tail
```

**Show only errors:**
```bash
devicesdk logs my-project my-device --level error
```

**Tail with a larger initial batch:**
```bash
devicesdk logs my-project my-device --tail --lines 100
```

**Machine-readable output:**
```bash
devicesdk logs my-project my-device --json | jq '.data.entries[].message'
```

## Output Format

Each log line is printed as:

```
HH:MM:SS.mmm  [LEVEL]  message
```

Log levels are color-coded when output is a terminal:

| Level | Color |
|---|---|
| `log` / `info` | Cyan |
| `warn` | Yellow |
| `error` | Red |
| `debug` | Gray |

## JSON output

`--json` (or `DEVICESDK_OUTPUT=json`) keeps stdout machine-readable. A one-shot
run emits one envelope with the same shape as every other command:

```json
{
  "ok": true,
  "command": "logs",
  "data": {
    "projectId": "my-project",
    "deviceId": "my-device",
    "entries": [
      { "id": "...", "level": "error", "message": "...", "created_at": 1700000000000 }
    ]
  }
}
```

`--tail --json` streams newline-delimited JSON instead: history replay entries
first with `"replay": true`, then live entries as `{"event":"log","entry":{
...}}`, ending with `{"event":"stopped","exitCode":0}` on Ctrl-C.

## Tail Mode

With `--tail` / `-f`, `devicesdk logs` opens the watcher WebSocket and streams
new device log entries in real time. It replays the requested backfill, prints
`history_complete`, and keeps the socket open. If the connection drops it
reconnects with exponential backoff up to the attempt budget.

Press **Ctrl-C** to stop tailing.

## Notes

- Color output is suppressed automatically when stdout is not a TTY (e.g. when piped to a file).
- In tail mode, transient disconnects are retried with backoff; a 401/403 or
  429 upgrade rejection stops immediately with an actionable error.
