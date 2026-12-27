---
title: Plant watering
description: "Measures the soil and gives the plant a little water when it is dry. Parts, wiring for each board and the script."
sidebar:
  order: 12
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Measures the soil and gives the plant a little water when it is dry.

It checks once per hour and pumps for three seconds at a time. Before you trust it, read the raw values of dry and wet soil in the log and put them in `DRY` and `WET`.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Capacitive soil moisture sensor
- Relay or MOSFET module (3.3 V input)
- Small 5 V pump and hose

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Soil sensor, AOUT | 26 | 26 | 32 | 1 | 3 | 1 |
| Relay module of the pump, IN | 2 | 2 | 18 | 2 | 5 | 5 |

- Soil sensor: VCC to 3V3, GND to GND.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.
- Pump: its own 5 V supply, through the relay.

## Script

In the dashboard, open **Gallery** and choose **Plant watering**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const SOIL_PIN = 26;
const PUMP_PIN = 2;

// Read these two values in the log: the sensor in dry air and in wet soil.
const DRY = 3000;
const WET = 1300;
const WATER_BELOW = 30; // %
const PUMP_SECONDS = 3;

export class PlantWatering extends DeviceEntrypoint {
  crons = { check: "0 * * * *" }; // every hour

  async onDeviceConnect() {
    // If the connection fails while the pump runs, the board stops it.
    await this.env.DEVICE.configureFailsafe(10_000, { [PUMP_PIN]: "low" });
    await this.env.DEVICE.setGpioState(PUMP_PIN, "low");
    await this.measure();
  }

  async onCron() {
    const moisture = await this.measure();
    // A little water, then wait an hour while the soil takes it.
    if (moisture !== undefined && moisture < WATER_BELOW) await this.water();
  }

  async water() {
    console.log(`Watering for ${PUMP_SECONDS} seconds`);
    try {
      await this.env.DEVICE.setGpioState(PUMP_PIN, "high");
      await new Promise((done) => setTimeout(done, PUMP_SECONDS * 1000));
    } finally {
      await this.env.DEVICE.setGpioState(PUMP_PIN, "low");
    }
  }

  private async measure() {
    const soil = await this.env.DEVICE.getPinState(SOIL_PIN, "analog");
    if (soil.type !== "pin_state_update") return undefined;
    const raw = Number(soil.payload.value);
    const percent = Math.round(((DRY - raw) / (DRY - WET)) * 100);
    const moisture = Math.min(100, Math.max(0, percent));
    console.log(`Soil: ${moisture} % (raw value ${raw})`);
    await this.env.DEVICE.emitState("moisture", moisture);
    return moisture;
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
    "plant-watering": {
      main: "./src/devices/main.ts",
      className: "PlantWatering",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Dry plant: is the water tank empty?",
          entity_id: "moisture",
          condition: "below",
          value: 20,
          for_seconds: 10800, // 3 hours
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
