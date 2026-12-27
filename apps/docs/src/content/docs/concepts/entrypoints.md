---
title: Device Entrypoints
description: The class behind a device script - its hooks (onDeviceConnect, onMessage, onDeviceDisconnect, onCron), this.env (DEVICE, DEVICES, VARS), callable methods, and what happens on errors.
sidebar:
  order: 1
---

A device script is a TypeScript class that extends `DeviceEntrypoint`. The server creates one instance of it per device, and calls its methods when something happens: the board connects, sends an event, or a schedule is due.

The script runs on your server, not on the board. To write a first one step by step, see [Your First Device](/first-device/).

## Class structure

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
  crons = { off: "CRON_TZ=Europe/Lisbon 0 23 * * *" };

  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(4, true, "up");
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.state === "low") {
      await this.turnOn();
    }
  }

  async onCron(name: string) {
    if (name === "off") await this.env.DEVICE.setGpioState(5, "low");
  }

  async onDeviceDisconnect() {
    console.log("The lamp is offline");
  }

  // Your own method: other devices and the API can call it.
  async turnOn() {
    await this.env.DEVICE.setGpioState(5, "high");
    return "on";
  }
}
```

All these methods except your own are called **hooks**, and all are optional. The class name must be the `className` of the device in `devicesdk.ts`:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    lamp: {
      main: "./src/devices/lamp.ts",
      className: "Lamp",
      deviceType: "esp32c3",
      wifi: { ssid: "HomeNet", password: "my-wifi-password" },
    },
  },
});
```

A script that you deploy from the [dashboard editor](/guides/script-editor/) needs no `devicesdk.ts`.

## Lifecycle methods

### onDeviceConnect

Runs each time the board connects, also after a restart or a lost Wi-Fi. Configure pins and buses here, because a board that restarted has forgotten them. The [crons](/concepts/cron-scheduling/) start when this method finishes, so do not put an endless loop in it.

### onMessage

Runs for each message of the board that no command is waiting for:

| `message.type` | When |
|---|---|
| `gpio_state_changed` | An input that you monitor changed: `payload.pin`, `payload.state` |
| `local_rule` | A [local rule](/guides/local-rules/) set an output: `payload.rule`, `payload.pin`, `payload.state` |
| `button_event` | A click, double click or long press on a [button](/concepts/device-api/#configurebutton): `payload.pin`, `payload.event` |
| `uart_data` | Data from a [serial port](/guides/using-uart/#listen-to-a-port) that you listen to: `payload.port`, `payload.text`, `payload.data` |
| `command_error` | The board refused a command that did not wait: `payload.command_type`, `payload.error` |
| `command_ack` | The board did a command that did not wait: `payload.command_type` |

Answers to methods that wait, such as `getTemperature`, are returned by the method and do not arrive here. Always check `message.type` before you use `message.payload`.

### onDeviceDisconnect

Runs when the connection ends. Commands to the board fail at this point, but `kv`, `emitState` and `fetch` work. When a board loses power, the server can take up to a minute to notice. To be notified when a device is offline, use [alerts](/guides/alerts/) instead of code.

Stop your own timers here: a `setInterval` that you started in `onDeviceConnect` keeps running otherwise, and a second one starts at the next connection.

### onCron

Runs when a schedule in `crons` is due, with its name. See [Cron scheduling](/concepts/cron-scheduling/).

## What this.env has

### this.env.DEVICE

Commands for the board, and the data of this device:

```typescript
await this.env.DEVICE.setGpioState(5, "high");
await this.env.DEVICE.emitState("mode", "auto");
await this.env.DEVICE.kv.put("mode", "auto");
const mode = await this.env.DEVICE.kv.get<string>("mode");
```

The [Device API reference](/concepts/device-api/) has every method.

### this.env.DEVICES

The other devices of the same project, by slug. You call their methods as if they were in your class:

```typescript
await this.env.DEVICES["living-room-lamp"].turnOn();
```

For types and autocomplete, run `devicesdk build`, which writes `devicesdk-env.d.ts`, and use its `Env` type: `class Sensor extends DeviceEntrypoint<Env>`. See [Inter-device communication](/guides/inter-device-communication/).

### this.env.VARS

The [environment variables](/concepts/env-vars/) of the project:

```typescript
const url = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
```

### Logging

`console.log`, `info`, `warn`, `error` and `debug` write to the log of the device. Read it in its **Logs** page or with [`devicesdk logs`](/cli/logs/). The server keeps the last 1,000 lines, for 24 hours.

## Your own methods

A public method of your class can be called by other devices of the project, by the [API, the CLI and webhooks](/guides/actions/), and by [Home Assistant](/guides/home-assistant/).

- Arguments and results are copied, so use plain data: numbers, strings, objects and arrays.
- `private` only hides a method from TypeScript. To make a method impossible to call from outside, start its name with `#`.
- The hooks, `env` and `ctx` cannot be called.
- A method runs even when the board of its device is offline. `kv` works then; commands to the board fail.
- Calls between devices can be 3 levels deep. This stops two devices that call each other for ever.

## Order and memory

The hooks of one device run one at a time, in order. While one waits, for example for a slow `fetch`, the next event waits too. If you do not need the result, do not `await` it, but catch its error:

```typescript
fetch(url, { method: "POST", body }).catch((error) => console.error(error));
```

Calls to your own methods from outside do not wait in this line: they can run while a hook is waiting.

Variables of the class stay in memory between events and connections. They are lost when you deploy, when the script crashes and when the server restarts. Save what matters in [KV](/concepts/device-api/#kv-state).

## Errors

- An error in a hook, a timer or a promise goes to the log of the device, with the line of the script. The script keeps running.
- A script that blocks for 10 seconds, for example in an endless loop, is stopped and started again, after a wait that grows from 1 second to 5 minutes. Other devices are not affected.
- In the first minute after a deploy, errors like these can make the server [go back to the previous version](/concepts/versioning/#automatic).

## What a script can use

- `fetch`, timers and the other standard features of JavaScript.
- `@devicesdk/core` and its modules, such as [`@devicesdk/core/i2c`](/guides/using-i2c/#sensor-drivers).
- Packages from npm, when you deploy with the CLI, which puts them in one file. The most is 1 MiB per script.

Scripts have the same access to the server as the server itself. Deploy only code that you trust: see [Security](/guides/security/).

## Next steps

- [Device API reference](/concepts/device-api/) - every command
- [Recipes](/recipes/) - short complete scripts
- [`devicesdk test`](/cli/test/) - run a script without a board
