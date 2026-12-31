---
title: devicesdk test
description: "Test device scripts without hardware with devicesdk test: smoke test, scenario files (steps, expect, commandResponses) and JSON report"
sidebar:
  order: 999
---

`devicesdk test` runs your scripts in a headless harness: no board, no server and no browser. Use it before each deploy and in CI. Without a test file it checks that each script starts; with a scenario it checks what the script does.

## Usage

```bash
devicesdk test              # all devices
devicesdk test thermostat   # one device
devicesdk test --json
```

It exits with `0` when all the devices pass and `7` when one fails.

## Flags

| Flag | Description |
|---|---|
| `-c, --config <path>` | Path of `devicesdk.ts` |
| `--skip-typecheck` | Don't check the types |
| `--timeout <ms>` | Longest time for each device, at least 100. Default: 20000 |
| `--json` | Print a [JSON document](#json-report) |

The command first checks the types with the `typescript` package of your project. Type errors exit with `5` before anything runs.

Each device runs in its own process, so a script that never ends fails after 20 seconds and can't block the command. If there is a [`.dev.vars`](/cli/dev/#environment-variables-in-the-simulator) file, its values are in `this.env.VARS`.

## Smoke mode

A device without a scenario file gets a smoke test. The harness connects the device, runs each cron once and disconnects it. The test fails if a handler throws or never finishes.

The report has the result of the connection and of each cron, the errors, and the commands, calls to other devices, logs, state and KV of the script. To check them, write a scenario.

## Scenario mode

A scenario is a list of steps with the results you expect. Save it as `tests/<device>.scenario.json`, where `<device>` is the device id in `devicesdk.ts`.

This scenario tests a thermostat that turns a fan on above 22 °C:

```json
{
  "description": "Turns the fan on above 22 degrees",
  "vars": { "TARGET": "22" },
  "commandResponses": {
    "get_temperature": {
      "response": { "type": "temperature_result", "payload": { "celsius": 26 } }
    }
  },
  "steps": [
    {
      "connect": true,
      "expect": {
        "commands": [
          { "type": "set_gpio_state", "payload": { "pin": 4, "state": "low" } }
        ]
      }
    },
    {
      "description": "the cron reads 26 degrees",
      "tick": "*/5 * * * *",
      "expect": {
        "commands": [
          { "type": "get_temperature" },
          { "type": "set_gpio_state", "payload": { "pin": 4, "state": "high" } }
        ],
        "logs": [{ "level": "log", "contains": "fan on" }],
        "state": { "temperature": 26 },
        "kv": { "last_temp": 26 }
      }
    },
    { "disconnect": true }
  ]
}
```

It passes with this script:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Thermostat extends DeviceEntrypoint {
  crons = { read: "*/5 * * * *" };

  async onDeviceConnect() {
    await this.env.DEVICE.setGpioState(4, "low");
  }

  async onCron() {
    const target = Number((await this.env.VARS.get("TARGET")) ?? "22");
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;

    const { celsius } = reading.payload;
    await this.env.DEVICE.setGpioState(4, celsius > target ? "high" : "low");
    await this.env.DEVICE.emitState("temperature", celsius);
    await this.env.DEVICE.kv.put("last_temp", celsius);
    if (celsius > target) console.log("fan on");
  }
}
```

The steps run in order and the scenario stops at the first one that fails.

### Scenario fields

| Field | Description | Default |
|---|---|---|
| `steps` | The steps. Required | |
| `description` | Text for people | |
| `vars` | Strings for `this.env.VARS`. They win over `.dev.vars` | none |
| `commandResponses` | What the board answers, by command type | realistic values |
| `devices` | [Other devices](#other-devices) that the script calls | none |
| `capabilities` | Command types the board supports. Others fail with `command_not_supported` | all |
| `stepTimeoutMs` | Limit of each step | `10000` |
| `commandTimeoutMs` | Limit of a command that gets no answer | `5000` |

### Steps

A step has one action, an `expect`, or both. It can also have a `description`, which appears in the report.

| Action | What it does |
|---|---|
| `"connect": true` | Connects the device and runs `onDeviceConnect` |
| `"disconnect": true` | Runs `onDeviceDisconnect`. Commands sent after it fail |
| `"message": { "type": "...", "payload": {} }` | Sends a device event to `onMessage` |
| `"tick": "*/5 * * * *"` | Moves the clock to the next UTC time that matches and runs the crons that are due, once each |
| `"tick": 1767225600000` | Moves the clock to that time in epoch milliseconds. It can't go back |
| `"call": "method"` or `"call": { "method": "setTarget", "args": [21] }` | Calls a public method of the script |

### Expectations

`commands`, `calls` and `logs` compare with what that step produced. In a step without an action, they compare with everything since the start.

| Field | Passes when |
|---|---|
| `commands` | The commands are the same, in the same order and number. `type` and `payload` are optional, but a `payload` must match completely |
| `calls` | The calls to other devices are the same, in the same order and number. `device`, `method` and `args` are optional |
| `logs` | Each entry matches a log line that contains `contains`, with that `level` if you give one. Extra lines are fine |
| `state` | The last value of each entity is equal |
| `kv` | The stored value of each key is equal |
| `error` | The step fails with an error that contains this text: `"text"` or `{ "contains": "text" }` |

A step that throws fails the test, unless it has an `expect.error`.

### Answers from the board

Without `commandResponses` the board answers with normal values: pins are low, analog pins read `2048`, the temperature is 21.5 °C. Each entry changes one command type:

| Field | Effect |
|---|---|
| `response` | Answer with this `type` and `payload` |
| `error` | Fail with `Device error: <text>` |
| `timeout: true` | Never answer |
| `delayMs` | Wait before answering |

### Other devices

Each device runs alone in its test. For a script that calls [other devices](/guides/inter-device-communication/), `devices` says what each method of them returns, and `expect.calls` checks the calls:

```json
{
  "devices": { "lamp": { "isOn": true, "setPower": null } },
  "steps": [
    {
      "call": "goodNight",
      "expect": {
        "calls": [
          { "device": "lamp", "method": "isOn" },
          { "device": "lamp", "method": "setPower", "args": [false] }
        ]
      }
    }
  ]
}
```

A call to a device or a method that is not there fails. Use that to test a device that does not answer.

### Scenarios in TypeScript

A `tests/<device>.scenario.ts` file has the same fields, with types. If both files exist, the `.ts` one runs.

```typescript
import { defineScenario } from "@devicesdk/core/harness";

export default defineScenario({
  steps: [
    { connect: true },
    { tick: "*/5 * * * *", expect: { state: { temperature: 21.5 } } },
  ],
});
```

## JSON report

```json
{
  "ok": true,
  "command": "test",
  "data": {
    "projectId": "greenhouse",
    "typecheck": { "skipped": false, "errorCount": 0 },
    "devices": [
      {
        "device": "thermostat",
        "mode": "scenario",
        "ok": true,
        "errors": [],
        "crons": [],
        "logs": [],
        "commands": [],
        "calls": [],
        "state": [],
        "kv": {},
        "durationMs": 40
      }
    ],
    "passed": 1,
    "failed": 0,
    "total": 1,
    "durationMs": 900
  }
}
```

| `error.code` | Exit code | Meaning |
|---|---|---|
| `test_failed` | `7` | A device failed. `data` has the report; read `devices[].errors` |
| `typecheck_failed`, `build_failed` | `5` | The scripts don't compile |
| `scenario_invalid` | `2` | A scenario file has a wrong shape |
| `device_not_in_config` | `2` | There is no such device in `devicesdk.ts` |

## Related

- [Testing without hardware](/guides/testing/) - use the harness in Vitest or Jest
- [`devicesdk dev`](/cli/dev/) - try a script by hand
