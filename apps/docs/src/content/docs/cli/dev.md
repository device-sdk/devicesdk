---
title: devicesdk dev
description: "Run device scripts in the local web simulator with devicesdk dev: flags, .dev.vars, JSON events, and what is different from a real board"
sidebar:
  order: 999
---

`devicesdk dev` runs your scripts in a simulator on your computer and opens a web page with a virtual board. Use it to try a script without a board and without your server.

## Usage

```bash
devicesdk dev
```

Open `http://localhost:8181` and choose a device. When you save a script, the simulator reloads it. Press Ctrl-C to stop.

## Flags

| Flag | Description | Default |
|---|---|---|
| `-c, --config <path>` | Path of `devicesdk.ts`, or of its directory | [searched](/cli/#which-project-and-device-a-command-uses) |
| `-p, --port <port>` | Port of the web page. If it is busy, the next free one is used | `8181` |
| `--block-timeout <ms>` | Restart the scripts when one blocks for this long, from `2000` to `300000`. Also `DEVICESDK_DEV_BLOCK_TIMEOUT_MS` | `10000` |
| `--json` | Print [events](#json-events) instead of text | off |

## What the simulator does

- It runs the scripts with the same engine as the server: crons, `onMessage`, KV, `emitState` and calls between devices work the same way.
- You set inputs and see outputs on the page: digital pins, PWM, analog values, UART, and I2C with an SSD1306 display and a BME280 sensor.
- Reads that have no control on the page return fixed values: 21.5 °C, 45% humidity, `2048` for an analog pin, and one DS18B20 sensor with the ROM `28FF641E8D3C4A41`.
- `console.*`, `persistLog` and `emitState` appear in your terminal.

## Environment variables in the simulator

Put the values for `this.env.VARS` in a file named `.dev.vars`, next to `devicesdk.ts`:

```
API_KEY=test-key
TARGET=22
```

[`devicesdk test`](/cli/test/) reads the same file. Don't commit it.

## Differences from a real device

- KV, state and logs are in memory. A reload clears them.
- Addressable LEDs (WS2812) are not simulated. Test them on a board.
- All the devices run in one worker thread. If a script blocks, for example in an endless loop, all of them restart.
- The page only works on `localhost`, `127.0.0.1` or `[::1]`, with the same port. Another name or a forwarded port that changes the number returns `421 Misdirected Request`.

## JSON events

`devicesdk dev --json` prints one JSON object per line. It has no final envelope: errors are events too, and the last line is `stopped`.

| Event | When |
|---|---|
| `devices_loaded` | The config was read. `devices` has the ids |
| `port_changed` | The port was busy. `requested` and `using` have the ports |
| `dev_started` | The page is ready |
| `file_changed`, `rebuilding`, `dev_reloaded` | You saved a file |
| `dev_log`, `dev_state`, `dev_error` | Output of the scripts |
| `script_blocked`, `worker_restart` | A script blocked and was restarted |
| `warning`, `error` | A problem. `message` explains it; `error` also has a `code` |
| `stopped` | The command ended |

`dev_log` and `dev_state` contain whatever the scripts print, including secrets. Check them before you share them.

## Related

- [`devicesdk test`](/cli/test/) - run the same scripts as an automated test
- [`devicesdk inspect`](/cli/inspect/) - send commands to a real board
