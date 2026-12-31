---
title: More leak sensors
description: "A leak sensor under the sink or the washing machine that closes the valve on another board. Parts, wiring for each board and the script."
sidebar:
  order: 25
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

A leak sensor under the sink or the washing machine that closes the valve on another board.

Install it on as many boards as you want. While the floor is wet, it closes the water again every minute, so the valve also closes when its board was offline. **Open the water** of the other board works for longer than a minute only after all the sensors are dry.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Water leak sensor module with a digital output

## Other boards

Install these first, on other devices of the same project:

- The board with the valve: [Water leak](/automations/water-leak/). `VALVE_DEVICE` in the script is the name of that device.

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Leak sensor, DO | 2 | 2 | 18 | 2 | 5 | 5 |

- Leak sensor: VCC to 3V3, GND to GND.

## Script

In the dashboard, open **Gallery** and choose **More leak sensors**. It puts in the pins of your board, the names of the other devices and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const LEAK_PIN = 2; // low when the sensor is wet

const VALVE_DEVICE = "water-leak"; // the board with the valve

type Env = UserWorkerEnv<{
  [VALVE_DEVICE]: { closeWater(): Promise<void> };
}>;

export class LeakSensor extends DeviceEntrypoint<Env> {
  // While the floor is wet, again every minute: the valve can be offline.
  crons = { again: "* * * * *" };
  private wet = false;

  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(LEAK_PIN, true, "up", 50);
    const sensor = await this.env.DEVICE.getPinState(LEAK_PIN, "digital");
    if (sensor.type === "pin_state_update") {
      await this.report(sensor.payload.value === "low");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === LEAK_PIN) {
      await this.report(message.payload.state === "low");
    }
  }

  async onCron() {
    if (this.wet) await this.closeWater();
  }

  private async report(wet: boolean) {
    this.wet = wet;
    await this.env.DEVICE.emitState("leak", wet);
    if (wet) await this.closeWater();
  }

  private async closeWater() {
    try {
      await this.env.DEVICES[VALVE_DEVICE].closeWater();
      console.warn("Water leak: the valve is closed");
    } catch (error) {
      console.error(`Water leak, and the valve did not close: ${error}`);
    }
  }
}
```

## Alerts

The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    "leak-sensor": {
      main: "./src/devices/main.ts",
      className: "LeakSensor",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Water leak",
          entity_id: "leak",
          condition: "equals",
          value: true,
        },
      ],
    },
  },
});
```

To get the message on your phone, [set up alerts](/guides/alerts/) once on the server.

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
