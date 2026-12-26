---
title: devicesdk state
description: "Read the values a script publishes with emitState from the terminal with devicesdk state: latest value, history with --since, or live with --tail"
sidebar:
  order: 999
---

`devicesdk state` shows the values that a script publishes with `this.env.DEVICE.emitState(entity, value)`: the latest of each entity, the history of one, or a live stream.

## Usage

```bash
devicesdk state                                    # latest values, the only device of devicesdk.ts
devicesdk state sensor-1                           # latest values of one device
devicesdk state sensor-1 temperature --since 24h   # history of one entity
devicesdk state sensor-1 --tail                    # live
```

The server keeps the history for 7 days, up to 10,000 rows per device. Events of the hardware, such as `gpio_state_changed`, appear with `--tail` but are not stored. See [Emit State](/concepts/emit-state/).

## Flags

| Flag | Description | Default |
|---|---|---|
| `-e, --entity <name>` | Entity to read. Same as the second argument | all |
| `-s, --since <when>` | Start of the history: `45s`, `30m`, `24h`, `7d`, an ISO date or epoch milliseconds | the newest rows |
| `-n, --limit <n>` | Maximum number of history rows, up to `2000`. They are printed from the oldest to the newest | `100` |
| `-f, --tail` | Show the values as they arrive, until you press Ctrl-C. Ignores `--since` and `--limit` | off |
| `-p, --project <id>` | Project, instead of the one in `devicesdk.ts` | |
| `-c, --config <path>` | Path of `devicesdk.ts` | [searched](/cli/#which-project-and-device-a-command-uses) |
| `--json` | Print JSON | off |

## JSON output

The latest values:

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

The history of an entity also has `entity` and `nextCursor` in `data`. To read further back or to get averages, use `until`, `cursor` and `downsample` in the [REST API](/concepts/emit-state/#persistence-and-overhead).

With `--tail`, each value is one event. The latest values come first, with `"replay": true`:

```json
{ "event": "state", "entity_id": "temperature", "value": 21.6, "source": "user", "replay": false }
```

A stream that can't continue ends with a `state_session_error` event and exit code `1`.

## Related

- [Emit State](/concepts/emit-state/) - publish values from a script
- [`devicesdk logs`](/cli/logs/) - what the script printed
