---
title: devicesdk state
description: Read persisted entity state (last-known values, history) or stream state updates from a device
sidebar:
  order: 999
---


# devicesdk state

Read the entity state a device publishes with `this.env.DEVICE.emitState(entityId, value)`:
the last-known value per entity, one entity's history, or a live stream.

`emitState` values are stored on the server - the latest value per entity plus a
bounded history (7 days / 10,000 rows per device, whichever comes first, with
repeated values coalesced). Hardware auto-states such as `gpio_state_changed`
or `temperature_result` are broadcast live but **not** persisted; see
[Emit State](/concepts/emit-state/).

## Usage

```bash
devicesdk state [device-id] [entity] [options]
```

## Arguments

| Argument | Description |
|---|---|
| `device-id` | Device slug. Defaults to the single device in `devicesdk.ts` |
| `entity` | Entity id (e.g. `temperature`). Omit for last-known values |

## Options

| Option | Description |
|---|---|
| `-p, --project <id>` | Project id (overrides `devicesdk.ts`) |
| `-e, --entity <name>` | Entity id as a flag instead of the positional argument |
| `-s, --since <when>` | History at or after this point: `30m`, `24h`, `7d`, an ISO date, or epoch milliseconds. Without it the command shows the most recent rows |
| `-n, --limit <n>` | History rows to fetch (default `100`, max `2000`). Without `--since` these are the newest rows, still printed oldest-first |
| `-f, --tail` | Stream state values as the device emits them (Ctrl-C to stop) |
| `-c, --config <path>` | Path to `devicesdk.ts` |
| `--json` | Machine-readable output (NDJSON while `--tail` is active) |

## Examples

**Latest value per entity:**
```bash
devicesdk state
devicesdk state sensor-1
```

**One entity's history (last 24 hours):**
```bash
devicesdk state sensor-1 temperature --since 24h
devicesdk state sensor-1 temperature --since 2026-12-01 --limit 2000
```

**Live stream:**
```bash
devicesdk state sensor-1 --tail
devicesdk state sensor-1 --tail --entity temperature --json | jq
```

## JSON output

One-shot mode writes the standard CLI envelope:

```json
{
  "ok": true,
  "command": "state",
  "data": {
    "projectId": "greenhouse",
    "deviceId": "sensor-1",
    "states": [
      { "entity_id": "temperature", "value": 21.5, "source": "user", "updated_at": 1765450000000 }
    ]
  }
}
```

History mode adds `entity` and `nextCursor` (the REST API also accepts
`until`, `cursor` and `downsample`; the CLI exposes `--since`/`--limit`).
Control characters and ANSI escape sequences in device-supplied strings are
stripped before display. `--tail --json` streams one `{"event":"state", ...}`
object per line, with `replay: true` on the last-known values replayed when the
watch socket connects; `--since`/`--limit` are ignored in tail mode (a warning
says so).

## Related

- [Emit State](/concepts/emit-state/) - publishing values from a script
- [REST API](/concepts/device-api/) - `GET .../state` and `GET .../state/:entity`
- [devicesdk logs](/cli/logs/) - log output, including the same script errors
