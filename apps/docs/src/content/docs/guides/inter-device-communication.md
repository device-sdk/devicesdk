---
title: Inter-Device Communication
description: Call a method of another device in the same project with this.env.DEVICES - types, offline devices, errors and the limit of 3 calls deep.
sidebar:
  order: 999
---

A device can call the methods of the other devices in its project with `this.env.DEVICES`. Use it when the input is on one board and the output on another, for example a button in the hall and a lamp in the garage.

The call goes from script to script on your server. The boards never connect to each other.

## Call a method of another device

Every method that you add to the class of a device can be called by the others:

```typescript
import {
  DeviceEntrypoint,
  type DeviceResponse,
  OnboardLED,
  type UserWorkerEnv,
} from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
  async setPower(on: boolean) {
    await this.env.DEVICE.setGpioState(OnboardLED, on ? "high" : "low");
    return { on };
  }
}

type Env = UserWorkerEnv<{ lamp: Lamp }>;

export class Button extends DeviceEntrypoint<Env> {
  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(20, true, "up");
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "gpio_state_changed") return;
    const pressed = message.payload.state === "low";
    try {
      const result = await this.env.DEVICES.lamp.setPower(pressed);
      console.log("Lamp on:", result.on);
    } catch (error) {
      console.error(`The lamp did not answer: ${error}`);
    }
  }
}
```

`lamp` in `this.env.DEVICES.lamp` is the name of the device in `devicesdk.ts`:

```typescript
import { defineConfig } from "@devicesdk/cli";

const wifi = { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" };

export default defineConfig({
  projectId: "smart-home",
  devices: {
    lamp: {
      className: "Lamp",
      main: "./src/devices/home.ts",
      deviceType: "pico-w",
      wifi,
    },
    button: {
      className: "Button",
      main: "./src/devices/home.ts",
      deviceType: "pico-w",
      wifi,
    },
  },
});
```

Deploy both devices with `devicesdk deploy`. For a name with a hyphen, use brackets: `this.env.DEVICES["garage-lamp"]`.

## Types when each device has its own file

`devicesdk build` writes `devicesdk-env.d.ts` next to `devicesdk.ts`, with an `Env` type that knows all the devices of the project. Import it from there instead of writing the type yourself:

```text
import type { Env } from "../../devicesdk-env";
export class Button extends DeviceEntrypoint<Env> { ... }
```

Run `devicesdk build` again when you add a device to `devicesdk.ts`. Without `Env`, TypeScript does not know the devices and rejects the call.

## What can be called

- The methods written in the class itself. TypeScript hides `private` methods, but they can still be called at run time.
- Not `onDeviceConnect`, `onDeviceDisconnect`, `onMessage`, `onCron`, `env` or `ctx`.
- Not the methods that the class inherits from another class of yours.
- Only devices of the same project.

Pass and return plain data: numbers, text, lists and objects.

A call runs at once, even when the other device is in the middle of an `onMessage` or `onCron`.

## When the other board is offline

The method still runs, because the script is on the server. [KV](/concepts/device-api/#kv-state), variables and `fetch` work. A command to the hardware, such as `setGpioState`, throws `Device not connected`, and the caller gets that error.

To apply a change later, save it first and use it when the board connects:

```typescript
import { DeviceEntrypoint, OnboardLED } from "@devicesdk/core";

export class Lamp extends DeviceEntrypoint {
  async setPower(on: boolean) {
    await this.env.DEVICE.kv.put("on", on);
    try {
      await this.apply(on);
    } catch {
      console.warn("The lamp is offline; it changes when it connects.");
    }
  }

  async onDeviceConnect() {
    await this.apply((await this.env.DEVICE.kv.get<boolean>("on")) ?? false);
  }

  private async apply(on: boolean) {
    await this.env.DEVICE.setGpioState(OnboardLED, on ? "high" : "low");
  }
}
```

## Errors

A failed call rejects its promise. Catch it: an error that you do not catch ends the `onMessage` or `onCron` that made the call.

| Message | Meaning |
|---|---|
| `Device "x" not found in project` | No device with that name in the project |
| `Device "x" has no deployed script` | Run `devicesdk deploy` for it |
| `Method "x" not found` | The deployed version of the other device does not have the method |
| `Cannot call "x" remotely` | It is one of the methods that cannot be called |
| `Device not connected` | The method sent a command to a board that is offline |
| `Inter-device RPC call depth limit (3) exceeded` | See below |

## Call depth limit

A calls B, B calls C, C calls D: that is 3 calls deep, the maximum. One more fails with `Inter-device RPC call depth limit (3) exceeded`. The usual cause is two devices that call each other in a circle. Return a value to the caller instead of calling it back.

## Next steps

- [Automations with several boards](/automations/#several-boards) - ready to install, such as a wireless light switch.
- [Two devices that talk to each other](/recipes/two-devices-rpc/) - a complete project with a sensor and a fan.
- [Actions](/guides/actions/) - call the same methods from outside, over HTTP or a webhook.
- [Device entrypoints](/concepts/entrypoints/) - the methods that DeviceSDK calls.
