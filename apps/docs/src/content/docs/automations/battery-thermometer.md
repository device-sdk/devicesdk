---
title: Battery thermometer
description: "A thermometer for the garden or the shed that runs on a battery. Parts, wiring for each board and the script."
sidebar:
  order: 11
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

A thermometer for the garden or the shed that runs on a battery.

The board sleeps for 15 minutes, wakes up, measures and sleeps again. A longer sleep makes the battery last longer.

**Boards:** [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- DHT22 sensor
- 10 kOhm resistor, if the sensor has no board of its own
- ESP32 board made for batteries, and a battery

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- |
| DHT22, DATA | 18 | 2 | 5 | 5 |

- DHT22: VCC to 3V3, GND to GND, and the 10 kOhm resistor between DATA and 3V3.

## Script

In the dashboard, open **Gallery** and choose **Battery thermometer**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const DHT_PIN = 2;

const SLEEP_MINUTES = 15;

export class BatteryThermometer extends DeviceEntrypoint {
  // The board starts again after each sleep, so everything happens here.
  async onDeviceConnect() {
    try {
      const reading = await this.env.DEVICE.dhtRead(DHT_PIN, "dht22"); // or "dht11"
      if (reading.type === "dht_read_result") {
        await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
        await this.env.DEVICE.emitState("humidity", reading.payload.humidity_pct);
      }
    } catch (error) {
      // Sleep also when the sensor fails, to save the battery.
      console.error(`Sensor: ${error}`);
    }
    await this.env.DEVICE.deepSleep(SLEEP_MINUTES * 60);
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
    "battery-thermometer": {
      main: "./src/devices/main.ts",
      className: "BatteryThermometer",
      deviceType: "esp32",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Frost",
          entity_id: "temperature",
          condition: "below",
          value: 0,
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
