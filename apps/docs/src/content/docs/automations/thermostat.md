---
title: Thermostat
description: "Keeps a room at the temperature that you choose on a slider. Parts, wiring for each board and the script."
sidebar:
  order: 8
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Keeps a room at the temperature that you choose on a slider.

The heater turns off when the sensor fails, and also when the board loses the server for a minute. Do not use it as the only protection against frost or overheating.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- DS18B20 temperature sensor
- 4.7 kOhm resistor
- Relay module (3.3 V input)
- Heater

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| DS18B20, DATA | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- DS18B20: VDD to 3V3, GND to GND, and the 4.7 kOhm resistor between DATA and 3V3.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Thermostat**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const PROBE_PIN = 2;
const RELAY_PIN = 3;

const DEFAULT_TARGET = 20;
const MARGIN = 0.3; // keeps the heater from switching all the time

export class Thermostat extends DeviceEntrypoint {
  crons = { control: "* * * * *" }; // every minute
  private heating = false;

  async onDeviceConnect() {
    // Without the server, the board turns the heater off after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.emitState("target", await this.target());
    await this.setHeating(false);
  }

  async onCron() {
    let celsius: number;
    try {
      const reading = await this.env.DEVICE.onewireReadTemperature(PROBE_PIN);
      if (reading.type !== "onewire_temp_result") return;
      celsius = reading.payload.celsius;
    } catch (error) {
      // Never heat without knowing the temperature.
      await this.setHeating(false);
      throw error;
    }
    await this.env.DEVICE.emitState("temperature", celsius);
    const target = await this.target();
    if (celsius < target - MARGIN) await this.setHeating(true);
    if (celsius > target + MARGIN) await this.setHeating(false);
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

## Alerts

The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    "thermostat": {
      main: "./src/devices/main.ts",
      className: "Thermostat",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Room too cold",
          entity_id: "temperature",
          condition: "below",
          value: 10,
          for_seconds: 1800, // 30 minutes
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
