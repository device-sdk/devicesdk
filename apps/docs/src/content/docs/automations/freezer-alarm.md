---
title: Freezer alarm
description: "Warns you when the freezer gets too warm, before the food is lost. Parts, wiring for each board and the script."
sidebar:
  order: 21
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Warns you when the freezer gets too warm, before the food is lost.

The alert comes after 15 minutes above -12 °C, so that opening the door does not count. While the server is away the board keeps measuring, and it sends the values later.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- DS18B20 sensor, waterproof
- 4.7 kOhm resistor

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| DS18B20, DATA | 2 | 2 | 18 | 2 | 5 | 5 |

- DS18B20: VDD to 3V3, GND to GND, and the 4.7 kOhm resistor between DATA and 3V3.

## Script

In the dashboard, open **Gallery** and choose **Freezer alarm**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const PROBE_PIN = 2;

export class FreezerAlarm extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    // Without the server, the board keeps measuring and sends the values later.
    await this.env.DEVICE.setOfflineReadings(300, {
      temperature: { read: "ds18b20", pin: PROBE_PIN },
    });
  }

  async onCron() {
    const reading = await this.env.DEVICE.onewireReadTemperature(PROBE_PIN);
    if (reading.type !== "onewire_temp_result") return;
    await this.env.DEVICE.emitState("temperature", reading.payload.celsius);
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
    "freezer-alarm": {
      main: "./src/devices/main.ts",
      className: "FreezerAlarm",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "The freezer is too warm",
          entity_id: "temperature",
          condition: "above",
          value: -12,
          for_seconds: 900, // 15 minutes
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
