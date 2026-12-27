---
title: Bathroom fan
description: "Starts the fan when the shower makes the air humid, and stops it when the air is dry again. Parts, wiring for each board and the script."
sidebar:
  order: 9
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Starts the fan when the shower makes the air humid, and stops it when the air is dry again.

The fan starts above 70 % and stops below 60 %. The gap keeps it from switching all the time.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- DHT22 sensor
- 10 kOhm resistor, if the sensor has no board of its own
- Relay module (3.3 V input)
- Fan

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| DHT22, DATA | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- DHT22: VCC to 3V3, GND to GND, and the 10 kOhm resistor between DATA and 3V3.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Bathroom fan**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const DHT_PIN = 2;
const RELAY_PIN = 3;

const FAN_ON_ABOVE = 70; // % of humidity
const FAN_OFF_BELOW = 60;

export class BathroomFan extends DeviceEntrypoint {
  crons = { control: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(600_000, { [RELAY_PIN]: "low" });
    await this.setFan(false);
  }

  async onCron() {
    const reading = await this.env.DEVICE.dhtRead(DHT_PIN, "dht22"); // or "dht11"
    if (reading.type !== "dht_read_result") return;
    const { celsius, humidity_pct } = reading.payload;
    await this.env.DEVICE.emitState("temperature", celsius);
    await this.env.DEVICE.emitState("humidity", humidity_pct);
    if (humidity_pct > FAN_ON_ABOVE) await this.setFan(true);
    if (humidity_pct < FAN_OFF_BELOW) await this.setFan(false);
  }

  private async setFan(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("fan", on);
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
