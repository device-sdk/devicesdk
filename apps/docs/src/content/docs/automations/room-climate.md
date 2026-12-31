---
title: Room climate
description: "Temperature, humidity and air pressure of a room, every minute, with a chart. Parts, wiring for each board and the script."
sidebar:
  order: 7
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Temperature, humidity and air pressure of a room, every minute, with a chart.

A BME280 measures all three. If nothing arrives, read the log: a wrong wire or address is explained there.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- BME280 module (I2C, 3.3 V)

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| BME280, SDA | 4 | 4 | 21 | 22 | 5 | 8 |
| BME280, SCL | 5 | 5 | 22 | 23 | 6 | 9 |

- BME280: VCC to 3V3, GND to GND.

## Script

In the dashboard, open **Gallery** and choose **Room climate**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { BME280 } from "@devicesdk/core/i2c";

const SDA_PIN = 4;
const SCL_PIN = 5;

export class RoomClimate extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute
  private last?: { celsius: number; at: number };
  // Some modules use the address "0x77".
  private sensor = new BME280(this.env.DEVICE, { address: "0x76" });

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand({
      type: "i2c_configure",
      payload: { bus: 0, sda_pin: SDA_PIN, scl_pin: SCL_PIN, frequency: 100_000 },
    });
  }

  async onCron() {
    const { temperatureC, humidityPct, pressureHpa } = await this.sensor.read();
    this.last = { celsius: temperatureC, at: Date.now() };
    await this.env.DEVICE.emitState("temperature", temperatureC);
    await this.env.DEVICE.emitState("pressure", pressureHpa);
    // A BMP280 looks the same, but does not measure humidity.
    if (humidityPct !== undefined) {
      await this.env.DEVICE.emitState("humidity", humidityPct);
    }
  }

  /** For the scripts of other boards. */
  async getTemperature() {
    if (!this.last) return null;
    const { celsius, at } = this.last;
    return { celsius, minutesOld: (Date.now() - at) / 60_000 };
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
    "room-climate": {
      main: "./src/devices/main.ts",
      className: "RoomClimate",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Humid room",
          entity_id: "humidity",
          condition: "above",
          value: 70,
          for_seconds: 3600, // 1 hour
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
