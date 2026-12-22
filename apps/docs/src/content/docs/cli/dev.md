---
title: devicesdk dev
description: Run the local development simulator for DeviceSDK device scripts
sidebar:
  order: 999
---


## Usage

```bash
devicesdk dev [flags]
```

## Flags

- `-c, --config <path>` - Path to the `devicesdk.ts` config file (defaults to `./devicesdk.ts`).
- `-p, --port <port>` - Port for the dev server (default: `8181`).
- `--block-timeout <ms>` - Kill/restart the dev worker when a script blocks its event loop for this long (default: `10000`, minimum `2000`; env `DEVICESDK_DEV_BLOCK_TIMEOUT_MS`).

## Description

`devicesdk dev` starts a local simulator that loads your `devicesdk.ts`, bundles your device scripts with esbuild, and runs them at `http://localhost:8181`. Useful for iterating on a device script without flashing a real board on every change.

Device scripts run on the **same shared engine as the server**
(`@devicesdk/core/engine`) inside a worker thread. The simulator wires up:

- A pretend GPIO/PWM/ADC bus you can drive from the UI.
- An I2C bus mock with the bundled SSD1306 OLED + BME280 sensor stubs.
- Live reload - saving a `src/devices/*.ts` rebuilds the worker and reconnects the UI.
- Console output, `persistLog` and `emitState` streamed to your terminal.
- Crons while the simulated device is connected, and `DEVICES` RPC between the
  devices in the project.
- `.dev.vars` exposed as `VARS`; `fetch` uses Node's global fetch.

## JSON events

`devicesdk dev --json` emits one JSON object per line: `devices_loaded`,
`dev_started`, `file_changed`, `rebuilding`, `dev_reloaded`, `dev_log`,
`dev_state`, `dev_error`, `script_blocked`, `worker_restart`, `warning`,
`error`, `stopped`.

The server binds `127.0.0.1` only and validates `Host`/`Origin`. Opening the UI
through `0.0.0.0`, a machine hostname, or a forwarded host/port (devcontainers,
Codespaces, WSL port forwarding) returns **421 Misdirected Request**. Use
`http://127.0.0.1:<port>`, `http://localhost:<port>` or `http://[::1]:<port>`
on the same port instead (or forward that port so the browser URL keeps the
same host and port).

`dev_log` and `dev_state` are raw script output (`console.*`, `persistLog`,
`emitState`): they can contain secrets or personal data that the script prints.
Do not publish or attach those streams without reviewing them.

## Isolation and limitations

- Scripts run in a **worker thread**, not the CLI process and not a separate
  process per device. A synchronous infinite loop is detected by the worker
  heartbeat: the worker is killed and restarted, so the CLI and UI stay alive.
- Asynchronous throws (`setTimeout`, rejected promises) are caught in the
  worker, logged, and do not kill the dev server.
- There is no per-device memory isolation; one runaway script can take the
  worker down (then it is restarted). A blocked worker loses in-memory KV.
- KV/state/logs are in-memory per worker lifetime; a reload restarts the worker
  and resets KV (the production server persists it in SQLite).
- The simulated firmware sends the same mandatory `device_connected` handshake
  as real firmware (`protocol`, `firmware_version`, `device_type`,
  `capabilities`, `limits`). Incomplete or mismatched handshakes are rejected
  with close code `4400` and the same reflash message as the server; the
  capabilities announced by the UI gate commands like the server. Custom dev
  clients must send the full handshake payload (for example with
  `buildDeviceConnectedFrame`) rather than only `capabilities`. Unknown
  `limits`/`telemetry` extras are bounded and excess keys dropped by the shared
  parser, so oversized extras do not reject an otherwise valid handshake.
- Inbound WebSocket frames are capped at the shared `WS_MAX_PAYLOAD_BYTES`
  (64 KiB). A larger frame closes that connection with `1009` without stopping
  the dev server or worker.
- The simulator answers stateless commands with the same deterministic defaults
  as the headless harness: `21.5°C` temperature, `45%` relative humidity, an
  analog midpoint of `2048`, the canned DS18B20 ROM
  `28FF641E8D3C4A41`, and no random jitter. It also handles `set_pin_config`
  and announces it in `capabilities`; stateful GPIO, PWM, UART and display
  commands remain interactive.
- Real hardware peripherals not covered by the UI model (notably PIO/WS2812
  strips) are not simulated; deploy and flash a real board for those.

## Examples

```bash
# Default: read ./devicesdk.ts, serve on :8181
devicesdk dev

# Custom port
devicesdk dev --port 3000

# Custom config
devicesdk dev --config ./devicesdk.dev.ts
```

## Related

- [`devicesdk build`](/cli/build/) - bundle without serving the simulator.
- [`devicesdk deploy`](/cli/deploy/) - push to your server.
- [`devicesdk inspect`](/cli/inspect/) - drive a *real* device interactively.
