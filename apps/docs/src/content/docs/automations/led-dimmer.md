---
title: LED strip dimmer
description: "Switch and dim a one-color 12 V LED strip from the dashboard or Home Assistant. Parts, wiring for each board and the script."
sidebar:
  order: 4
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Switch and dim a one-color 12 V LED strip from the dashboard or Home Assistant.

PWM turns the strip on and off a thousand times per second, faster than the eye sees. The board keeps the last brightness after a power cut.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- 12 V LED strip, one color
- MOSFET module with a 3.3 V input
- 12 V power supply

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| MOSFET module, signal | 2 | 2 | 18 | 2 | 5 | 5 |

- MOSFET module: GND to GND of the board and of the 12 V supply.
- LED strip: to the output of the module.

## Script

In the dashboard, open **Gallery** and choose **LED strip dimmer**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 2;
const PWM_HZ = 1000;

export class LedDimmer extends DeviceEntrypoint {
  private on = false;
  private brightness = 50;

  async onDeviceConnect() {
    this.on = (await this.env.DEVICE.kv.get<boolean>("on")) ?? false;
    this.brightness = (await this.env.DEVICE.kv.get<number>("brightness")) ?? 50;
    await this.apply();
  }

  async setLight(on: boolean) {
    this.on = on;
    await this.env.DEVICE.kv.put("on", on);
    await this.apply();
  }

  async toggleLight() {
    await this.setLight(!this.on);
  }

  /** From 0 to 100. */
  async setBrightness(percent: number) {
    this.brightness = Math.min(100, Math.max(0, percent));
    await this.env.DEVICE.kv.put("brightness", this.brightness);
    await this.setLight(this.brightness > 0);
  }

  private async apply() {
    // The eye sees small steps better in the dark: square the value.
    const duty = this.on ? (this.brightness / 100) ** 2 : 0;
    await this.env.DEVICE.setPwmState(LED_PIN, PWM_HZ, duty);
    await this.env.DEVICE.emitState("light", this.on);
    await this.env.DEVICE.emitState("brightness", this.brightness);
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
