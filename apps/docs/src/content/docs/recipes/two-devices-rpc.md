---
title: How do I make two devices talk to each other?
description: A sensor on one board controls a fan on another with this.env.DEVICES.controller.method() - config, typed script and what happens when one is offline.
sidebar:
  order: 90
---

A board in one room measures the temperature, and a board in another turns a fan on or off. The sensor calls a method of the controller with `this.env.DEVICES`. The call goes through your server: the boards don't need to reach each other.

## Wiring

You need two Pico W boards. Nothing has to be connected: the sensor is the one inside the chip, and the onboard LED of the second board stands for the fan. For a real fan, connect a relay module to a free GPIO and use its number instead of `OnboardLED`.

## `devicesdk.ts`

Both classes are in one file here. Each device picks its own with `className`.

```typescript
import { defineConfig } from "@devicesdk/cli";

const wifi = { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" };

export default defineConfig({
  projectId: "two-rooms",
  devices: {
    sensor: {
      className: "Sensor",
      main: "./src/devices/climate.ts",
      deviceType: "pico-w",
      wifi,
    },
    controller: {
      className: "Controller",
      main: "./src/devices/climate.ts",
      deviceType: "pico-w",
      wifi,
    },
  },
});
```

## `src/devices/climate.ts`

```typescript
import {
  DeviceEntrypoint,
  OnboardLED,
  type UserWorkerEnv,
} from "@devicesdk/core";

const FAN_ON_ABOVE = 25;
const FAN_OFF_BELOW = 23;

export class Controller extends DeviceEntrypoint {
  /** Other devices can call every method that you add to the class. */
  async reportTemperature(celsius: number): Promise<{ fan: boolean }> {
    let fan = (await this.env.DEVICE.kv.get<boolean>("fan")) ?? false;
    if (celsius > FAN_ON_ABOVE) fan = true;
    if (celsius < FAN_OFF_BELOW) fan = false;
    await this.env.DEVICE.kv.put("fan", fan);
    await this.env.DEVICE.setGpioState(OnboardLED, fan ? "high" : "low");
    return { fan };
  }
}

// The key is the name of the device in devicesdk.ts.
type Env = UserWorkerEnv<{ controller: Controller }>;

export class Sensor extends DeviceEntrypoint<Env> {
  crons = { sample: "* * * * *" }; // every minute

  async onCron() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    const { celsius } = reading.payload;
    try {
      const { fan } =
        await this.env.DEVICES.controller.reportTemperature(celsius);
      console.log(`${celsius.toFixed(1)} °C, fan ${fan ? "on" : "off"}`);
    } catch (error) {
      console.warn(`The controller did not answer: ${error}`);
    }
  }
}
```

The fan turns on above 25 degrees and off below 23. In between it stays as it is, so that it does not switch all the time.

## Deploy

```bash
devicesdk deploy
devicesdk flash sensor       # with the first board on USB
devicesdk flash controller   # with the second board on USB
devicesdk logs two-rooms sensor --tail
```

Each minute the sensor writes a line such as `26.8 °C, fan on`, and the LED of the other board follows. Hold a finger on the chip of the sensor to warm it up.

## When the controller is offline

The method still runs, because the script is on the server. The new state is saved in KV, then `setGpioState` throws `Device not connected`, and the `catch` of the sensor writes it to the log. A minute later the sensor tries again.

If the controller loses the connection while the fan is on, the fan stays on. To turn it off, use [fail-safe outputs](/concepts/device-api/#fail-safe-outputs).

## Next steps

- [Inter-device communication](/guides/inter-device-communication/) - types with one file for each device, errors and limits.
- [Actions](/guides/actions/) - call the same method over HTTP.
