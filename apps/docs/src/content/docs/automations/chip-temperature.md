---
title: Chip temperature
description: "Reads the temperature sensor inside the chip and shows its history. Nothing to connect. Parts, wiring for each board and the script."
sidebar:
  order: 2
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Reads the temperature sensor inside the chip and shows its history. Nothing to connect.

The value is that of the chip, which is warmer than the room. For the room, use a real sensor, as in **Room climate**.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Script

In the dashboard, open **Gallery** and choose **Chip temperature**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class ChipTemperature extends DeviceEntrypoint {
  crons = { measure: "* * * * *" }; // every minute

  async onDeviceConnect() {
    await this.measure();
  }

  async onCron() {
    await this.measure();
  }

  private async measure() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    const { celsius } = reading.payload;
    await this.env.DEVICE.emitState("chip_temperature", celsius);
    console.log(`Chip: ${celsius.toFixed(1)} °C`);
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
