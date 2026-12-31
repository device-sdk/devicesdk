---
title: Testing without hardware
description: "Unit test device scripts in Vitest or Jest with createHarness from @devicesdk/core/harness: fake DEVICE, KV, VARS and DEVICES, clock and crons"
sidebar:
  order: 999
---

You can test a device script without a board and without a server. There are three ways:

| Way | Use it to |
|---|---|
| [`devicesdk test`](/cli/test/) | Check that every script starts, and run scenario files. No test runner needed |
| `createHarness` in your own tests, on this page | Write tests in TypeScript with Vitest or Jest |
| [`devicesdk dev`](/cli/dev/) | Try a script by hand in a web page |

All three run the scripts with the same engine as the server, so handlers, crons, KV and calls between devices behave the same way.

Start with `devicesdk test`:

```bash
devicesdk test                # every device
devicesdk test thermostat     # one device
```

To check commands, logs, state or KV, add a [scenario file](/cli/test/#scenario-mode). Use the harness when a scenario is not enough, for example to test several devices together.

## Write a unit test with the harness

Install a test runner in your project:

```bash
npm install --save-dev vitest
```

This is the script to test, `src/devices/thermostat.ts`. It turns a fan on when it is hot:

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
  }
}
```

Build it with `devicesdk build`, and save the test as `tests/thermostat.test.ts`:

```typescript
import { pathToFileURL } from "node:url";
import { createHarness } from "@devicesdk/core/harness";
import { expect, test } from "vitest";

test("turns the fan on when it is hot", async () => {
  const h = await createHarness({
    bundle: pathToFileURL(".devicesdk/build/thermostat.js").href,
    className: "Thermostat",
    vars: { TARGET: "22" },
    commandResponses: {
      get_temperature: {
        response: { type: "temperature_result", payload: { celsius: 26 } },
      },
    },
  });

  await h.connect();
  await h.runCron("read");

  expect(h.errors).toEqual([]);
  expect(h.commands.map((c) => c.type)).toEqual([
    "set_gpio_state",
    "get_temperature",
    "set_gpio_state",
  ]);
  expect(h.lastState.temperature).toBe(26);
  expect(h.kv.last_temp).toBe(26);
});
```

Run both:

```bash
npx devicesdk build && npx vitest run
```

## Options of createHarness

| Option | Description | Default |
|---|---|---|
| `bundle` | URL of the built script. For a file, use `pathToFileURL(path).href` | |
| `entrypoint` | The class itself, instead of `bundle` | |
| `className` | Name of the exported class in the bundle | the only export |
| `vars` | Values of `this.env.VARS` | none |
| `commandResponses` | [Answers of the board](/cli/test/#answers-from-the-board) by command type. A value can also be a function that gets the command | realistic values |
| `capabilities` | Command types the board supports. Others throw `command_not_supported` | all |
| `devices` | Other harnesses the script can call, see [Test two devices together](#test-two-devices-together), or [what their methods return](/cli/test/#other-devices) | none |
| `now` | Start of the clock, in epoch milliseconds | current time |
| `stepTimeoutMs` | Limit of each call to the harness | `10000` |
| `commandTimeoutMs` | Limit of a command that gets no answer | `5000` |
| `echoConsole` | Also print the logs of the script | `false` |

## What you can do with the harness

| Method | What it does |
|---|---|
| `h.connect()`, `h.disconnect()` | Run `onDeviceConnect` and `onDeviceDisconnect` |
| `h.message({ type, payload })` | Send an event to `onMessage` |
| `h.runCron(name)` | Move the clock to the next time of that cron and run it once |
| `h.tick(when)` | Move the clock to a cron expression, an epoch time or a `Date`, and run the crons that are due, once each |
| `h.call(method, [arg1, arg2])` | Call a public method of the script |

Then check what happened:

| Property | Content |
|---|---|
| `h.commands` | Commands sent to the board: `type`, `payload` |
| `h.calls` | Calls to other devices: `device`, `method`, `args` |
| `h.logs` | Output of `console.*` and `persistLog`: `level`, `message` |
| `h.state` | Every `emitState`: `entityId`, `value` |
| `h.lastState` | Last value of each entity |
| `h.kv` | Stored values |
| `h.errors` | Errors thrown by the handlers |

An error in a handler doesn't reject `h.connect()` or `h.message()`: as on the server, it is recorded and the script continues. Check `h.errors` in each test.

## Test two devices together

Pass the same object to both harnesses, and add each one to it with its device id:

```typescript
import { createHarness, type DeviceHarness } from "@devicesdk/core/harness";

const devices: Record<string, DeviceHarness> = {};
devices.button = await createHarness({
  bundle: new URL("../.devicesdk/build/button.js", import.meta.url).href,
  devices,
});
devices.lamp = await createHarness({
  bundle: new URL("../.devicesdk/build/lamp.js", import.meta.url).href,
  devices,
});

await devices.lamp.connect();
await devices.button.connect();
```

A call can go through up to 3 devices, as on the server.

## Limits

- Crons only run while the device is connected. Times that you skip with `tick` are not run later.
- Commands fail with `Device not connected` before `connect()` and after `disconnect()`.
- The harness can stop code that waits forever, but not an endless loop. `devicesdk test` can, because it runs each device in its own process.
- KV has the limits of the server: keys up to 128 characters, values up to 64 KiB, and no key that starts with `__internal:`.

## Related

- [`devicesdk test`](/cli/test/) - flags, scenario format and JSON report
- [Device entrypoints](/concepts/entrypoints/) - the handlers and `this.env`
