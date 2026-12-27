---
title: Blink the onboard LED
description: "The first script for a new board. Nothing to connect. Parts, wiring for each board and the script."
sidebar:
  order: 1
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

The first script for a new board. Nothing to connect.

A timer changes the LED every second. It stops when the board disconnects.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Script

In the dashboard, open **Gallery** and choose **Blink the onboard LED**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 99; // the LED on the board

export class Blink extends DeviceEntrypoint {
  private timer?: ReturnType<typeof setInterval>;
  private on = false;

  async onDeviceConnect() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.toggle(), 1000);
    await this.toggle();
  }

  async onDeviceDisconnect() {
    clearInterval(this.timer);
  }

  private async toggle() {
    this.on = !this.on;
    await this.env.DEVICE.setGpioState(LED_PIN, this.on ? "high" : "low");
  }
}
```

## Next steps

- [All automations](/automations/)
- [Device API](/concepts/device-api/) - everything that a script can do
