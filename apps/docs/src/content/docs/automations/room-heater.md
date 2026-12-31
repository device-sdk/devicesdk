---
title: Heater with a sensor in another room
description: "Switches a heater by the temperature that another board measures, at the place where you sit. Parts, wiring for each board and the script."
sidebar:
  order: 24
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Switches a heater by the temperature that another board measures, at the place where you sit.

The heater asks for the temperature every minute. It turns off when the last measurement is more than 5 minutes old, and also when its board loses the server for a minute. Do not use it as the only protection against frost or overheating.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Relay module (3.3 V input)
- Heater

## Other boards

Install these first, on other devices of the same project:

- The board with the sensor: [Room climate](/automations/room-climate/). `SENSOR_DEVICE` in the script is the name of that device.

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Relay module, IN | 2 | 2 | 18 | 2 | 5 | 5 |

- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Heater with a sensor in another room**. It puts in the pins of your board, the names of the other devices and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type UserWorkerEnv } from "@devicesdk/core";

const RELAY_PIN = 2;

const SENSOR_DEVICE = "room-climate"; // the board with the sensor

const DEFAULT_TARGET = 20;
const MARGIN = 0.3; // keeps the heater from switching all the time
const MAX_MINUTES_OLD = 5;

type Env = UserWorkerEnv<{
  [SENSOR_DEVICE]: {
    getTemperature(): Promise<{ celsius: number; minutesOld: number } | null>;
  };
}>;

export class RoomHeater extends DeviceEntrypoint<Env> {
  crons = { control: "* * * * *" }; // every minute
  private heating = false;

  async onDeviceConnect() {
    // Without the server, the board turns the heater off after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.emitState("target", await this.target());
    await this.setHeating(false);
  }

  async onCron() {
    const reading = await this.env.DEVICES[SENSOR_DEVICE].getTemperature().catch(
      (error) => {
        console.error(`${SENSOR_DEVICE}: ${error}`);
        return null;
      },
    );
    if (!reading || reading.minutesOld > MAX_MINUTES_OLD) {
      // Never heat without knowing the temperature.
      console.warn("No new temperature from the other board");
      await this.setHeating(false);
      return;
    }
    const target = await this.target();
    if (reading.celsius < target - MARGIN) await this.setHeating(true);
    if (reading.celsius > target + MARGIN) await this.setHeating(false);
  }

  /** The new temperature counts from the next minute on. */
  async setTarget(celsius: number) {
    await this.env.DEVICE.kv.put("target", celsius);
    await this.env.DEVICE.emitState("target", celsius);
  }

  private async target() {
    return (await this.env.DEVICE.kv.get<number>("target")) ?? DEFAULT_TARGET;
  }

  private async setHeating(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    if (on !== this.heating) console.log(on ? "Heating" : "Heater off");
    this.heating = on;
    await this.env.DEVICE.emitState("heating", on);
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
