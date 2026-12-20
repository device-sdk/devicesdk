---
title: devicesdk test
description: Run device scripts headlessly with the built-in harness (no hardware)
sidebar:
  order: 999
---

`devicesdk test` runs the selected device scripts in the built-in headless
harness without hardware, network or a server connection, so a smoke pass or
scenario can validate a script before it is deployed.

## Usage

```bash
devicesdk test [device]
```

## Flags

- `-c, --config <path>` - Path to the `devicesdk.ts` config file.
- `--skip-typecheck` - Skip the TypeScript check before running.
- `--json` - Emit one machine-readable JSON document.

## Description

`devicesdk test` bundles the selected devices (same esbuild pipeline as
`devicesdk build`), loads each one in the **headless harness**, and reports
what the script did. It never touches a real device, the network, or your
server.

Before running, the project is typechecked with the `typescript` installed in
**your project** (resolved from the directory that contains `devicesdk.ts`). If
that package is missing, the check is skipped with a warning; pass
`--skip-typecheck` to skip it explicitly. Type errors print
`file:line:column TSxxxx: message` and exit with code `5` before anything runs.

### Smoke mode (no scenario file)

For every selected device the harness:

1. instantiates the bundled class with fake `DEVICE`, `DEVICES` and `VARS`;
2. calls `onDeviceConnect()`;
3. runs `onCron(name)` once for every declared cron, advancing the clock to its
   next UTC occurrence;
4. reports logs, commands, emitted state, KV and any error.

A script that throws in load/connect/cron, or whose async code never finishes,
fails the device. A synchronous infinite loop cannot be interrupted inside the
harness, so `devicesdk test` runs every device in a **separate child process**
with a hard per-device timeout (`--timeout`, default 20 s) and kills its process
group; a stuck bundle or scenario can never hang the CLI or CI. The child exits
explicitly after reporting, so user timers cannot keep it alive.

### Scenario mode

Add `tests/<device>.scenario.json` (or `.ts`, which exports
`defineScenario({...}) as default`). Steps run in order; each step may carry an
`expect` block.

```json
{
  "description": "Thermostat turns the fan on above 25°C",
  "vars": { "TARGET": "22" },
  "capabilities": ["set_gpio_state", "get_temperature"],
  "commandResponses": {
    "get_temperature": { "response": { "type": "temperature_result", "payload": { "celsius": 26 } } }
  },
  "steps": [
    { "connect": true,
      "expect": { "commands": [{ "type": "set_gpio_state", "payload": { "pin": 99, "state": "high" } }] } },
    { "tick": "*/5 * * * *", "expect": { "state": { "temperature": 26 } } },
    { "call": { "method": "handleTemperature", "args": [26] },
      "expect": { "logs": [{ "level": "log", "contains": "fan on" }] } },
    { "disconnect": true }
  ]
}
```

#### Steps

| Key | Meaning |
|---|---|
| `connect: true` | Call `onDeviceConnect()`. |
| `disconnect: true` | Call `onDeviceDisconnect()`; commands then fail like an offline device. |
| `message: { type, payload?, id? }` | Deliver a device event to `onMessage`. |
| `tick: "*/5 * * * *"` | Advance the controllable clock to the next UTC match and fire due crons once (missed slots are skipped, never replayed). |
| `tick: 1767225600000` | Advance to an absolute epoch-ms timestamp. Must be after the current harness time. |

Optional top-level `stepTimeoutMs` (default 10000) and `commandTimeoutMs`
(default 5000, below the step timeout so a stalled command reports a command
timeout) tune the per-step limits.
| `call: "method"` or `{ method, args }` | Call a public method (same rules as inter-device RPC; lifecycle hooks are blocked). |

A step with only `expect` is allowed and checks cumulative state/KV plus
everything recorded since the start.

#### Expectations

- `commands` - commands produced **by that step**, in order and exact count.
  Each entry may set `type` and/or a partial `payload`.
- `logs` - every entry must match at least one line from the step
  (`level` optional, `contains` required). Extra lines are fine.
- `state` - last emitted value for each entity id.
- `kv` - final value for each key (JSON deep equality).
- `error` - the step must fail; a string or `{ "contains": "..." }`.
  Without it, any thrown error fails the step.

A throwing lifecycle handler is recorded as a step error and does not stop the
remaining lifecycle work (matching the server, which logs and continues); one
failing cron does not skip the other due crons. Concurrent `message()` calls are
serialized FIFO per device. The harness's inter-device RPC limit (depth 3) is
stricter than the current server scriptHost, which does not propagate the depth
counter; this is documented and intentional.

The harness answers commands with realistic defaults (LED off, ADC midpoint,
`21.5 °C`, one DS18B20 ROM, zeros for reads) and `command_error` responses
reject with `Device error: …`. Commands outside `capabilities` throw
`command_not_supported`. `commandResponses` lets a scenario override any command
type with a `response`, an `error`, a `timeout`, or a `delayMs`.

## JSON output

`--json` uses the standard CLI envelope. Success:

```json
{ "ok": true, "command": "test", "data": {
  "projectId": "greenhouse",
  "typecheck": { "skipped": false, "errorCount": 0 },
  "devices": [{ "device": "thermostat", "mode": "scenario", "ok": true,
    "errors": [], "logs": [], "commands": [], "state": [], "kv": {} }],
  "passed": 1, "failed": 0, "total": 1, "durationMs": 42 } }
```

Failure uses `"code": "test_failed"` (exit code `7`) with the same `data`
attached. Invalid scenarios exit `2` (`scenario_invalid`); build/typecheck
failures exit `5` (`build_failed` / `typecheck_failed`).

## Related

- [Headless harness](/guides/testing/) - use the same harness in unit tests.
- [`devicesdk build`](/cli/build/) - bundling and typecheck.
