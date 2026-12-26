---
title: Your First Device
description: Write a device script step by step - react to a button, drive an LED, keep a value with KV, run a cron - then try it in the simulator and deploy it.
sidebar:
  order: 2
---

This page builds a small script: a button turns the LED of the board on and off, the server remembers how many times you pressed it, and a line in the log reports it every minute.

You need a board that is already online. If you do not have one, follow the [Quickstart](/quickstart/) first.

## Where the code runs

Your script is a TypeScript class that runs **on your server, not on the board**. The board runs a fixed firmware: it sends events to the script, such as "pin 4 changed", and does what the script asks, such as "set pin 2 high". That is why you can deploy new code without a cable, and use `fetch` or variables as in any program.

It also means that the script controls the board only while the board is connected.

## Wire the button

Connect one side of a push button to **GPIO 4** and the other side to **GND**. No resistor is needed: the script turns on the one inside the chip. GPIO 4 exists on every supported board; look for the label `GP4`, `IO4` or `4`.

With this wiring, the pin reads `high` at rest and `low` while you press.

## Write the script

Replace the content of `src/devices/device.ts` with:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const BUTTON_PIN = 4;
// 99 is the LED of the board.
const LED_PIN = 99;

export class Device extends DeviceEntrypoint {
  crons = { report: "* * * * *" }; // every minute
  private on = false;

  // The board connected: prepare its pins.
  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(BUTTON_PIN, true, "up");
    await this.env.DEVICE.setGpioState(LED_PIN, this.on ? "high" : "low");
    console.log("Ready");
  }

  // The board sent something.
  async onMessage(message: DeviceResponse) {
    if (message.type === "command_error") {
      console.error(message.payload.command_type, message.payload.error);
      return;
    }
    if (message.type !== "gpio_state_changed") return;
    if (message.payload.pin !== BUTTON_PIN || message.payload.state !== "low") return;

    this.on = !this.on;
    await this.env.DEVICE.setGpioState(LED_PIN, this.on ? "high" : "low");

    const presses = ((await this.env.DEVICE.kv.get<number>("presses")) ?? 0) + 1;
    await this.env.DEVICE.kv.put("presses", presses);
    await this.env.DEVICE.emitState("presses", presses);
  }

  // A schedule in `crons` is due.
  async onCron(name: string) {
    if (name === "report") {
      const presses = (await this.env.DEVICE.kv.get<number>("presses")) ?? 0;
      console.log(`Pressed ${presses} times`);
    }
  }
}
```

The class name must be the `className` of the device in `devicesdk.ts`: here, `Device`.

## How the script works

- **`onDeviceConnect`** runs each time the board connects. A board that restarted has forgotten its pins, so set them up here.
- **`onMessage`** receives what the board sends. `gpio_state_changed` arrives when a pin that you monitor changes, not for its state at the start. Check `message.type` first: TypeScript then knows the fields of `message.payload`.
- **`command_error`** says that the board refused a command. `setGpioState` does not wait for the board, so its errors arrive here.
- **`onCron`** runs on the [schedules](/concepts/cron-scheduling/) in `crons`, in UTC, while the board is connected.
- **`this.on`** is a normal variable: it is lost when you deploy or restart the server. **`this.env.DEVICE.kv`** is saved on disk, so `presses` survives both.
- **`emitState`** publishes a value: the **State** page of the device shows it with its history. See [Emit state](/concepts/emit-state/).
- **`console.log`** writes to the log of the device.

There is also `onDeviceDisconnect`, and you can add methods of your own that [other devices](/guides/inter-device-communication/) or an [HTTP request](/guides/actions/) can call. [Device entrypoints](/concepts/entrypoints/) describes all of it.

## Try it without a board

The simulator runs your script on your computer, with a simulated board in the browser. It does not need the server:

```bash
npx @devicesdk/cli dev
```

Open `http://localhost:8181`, connect the simulated board and change pin 4.

## Deploy it

With the CLI, from the directory of the project:

```bash
npx @devicesdk/cli deploy
npx @devicesdk/cli logs device --tail
```

Or in the dashboard: open the device, paste the script in its **Script** page, click **Deploy Script** and open **Logs**.

The board restarts by itself, connects in a few seconds and the log shows `Ready`. You do not flash it again. Press the button: the LED changes at once. If it does not:

- `GPIO pin is reserved` in the log: `LED_PIN` is not a pin of your board. See the comment in the script.
- One press counts twice: contacts of a button bounce. The [button recipe](/recipes/button-toggles-led/) shows how to ignore it.

## Next Steps

- [Device API reference](/concepts/device-api/) - every command: PWM, sensors, I2C, SPI, UART and more
- [Recipes](/recipes/) - short complete scripts for common jobs
- [Home Assistant](/guides/home-assistant/) - show the values of your device there
- [Environment variables](/concepts/env-vars/) - keep API keys out of your code
- [Testing](/guides/testing/) - check a script automatically before you deploy it
