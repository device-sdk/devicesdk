---
title: Wake-up light
description: "An LED strip that gets brighter for half an hour before you get up, like a sunrise. Parts, wiring for each board and the script."
sidebar:
  order: 6
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

An LED strip that gets brighter for half an hour before you get up, like a sunrise.

It starts Monday to Friday at 6:30 in your time zone. After the sunrise the light stays on for half an hour. Change the time in `crons`.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- WS2812 LED strip, 30 LEDs
- 330 Ohm resistor
- 5 V power supply, 2 A

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- |
| LED strip, DIN, through the 330 Ohm resistor | 2 | 2 | 2 | 5 | 5 |

- LED strip: 5V to the power supply, GND to the power supply and to GND of the board.

## Script

In the dashboard, open **Gallery** and choose **Wake-up light**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 2;
const NUM_LEDS = 30;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const SUNRISE_MINUTES = 30;
const STAY_ON_MINUTES = 30;

export class WakeUpLight extends DeviceEntrypoint {
  crons = {
    everyMinute: "* * * * *",
    sunrise: `CRON_TZ=${TIME_ZONE} 30 6 * * 1-5`, // Monday to Friday at 6:30
  };
  private minute = -1; // -1: no sunrise at the moment

  async onDeviceConnect() {
    await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
    await this.setLight(false);
  }

  async onCron(name: string) {
    if (name === "sunrise") {
      await this.startSunrise();
    } else if (this.minute >= 0) {
      this.minute++;
      if (this.minute >= SUNRISE_MINUTES + STAY_ON_MINUTES) {
        await this.setLight(false);
      } else if (this.minute <= SUNRISE_MINUTES) {
        await this.show(this.minute / SUNRISE_MINUTES);
      }
    }
  }

  async startSunrise() {
    this.minute = 0;
    await this.show(0.01);
    await this.env.DEVICE.emitState("light", true);
  }

  async setLight(on: boolean) {
    this.minute = -1;
    await this.show(on ? 1 : 0);
    await this.env.DEVICE.emitState("light", on);
  }

  /** From 0 (off) to 1 (bright): first red, then orange, then warm white. */
  private async show(level: number) {
    const color: [number, number, number] = [
      Math.round(255 * level),
      Math.round(150 * level ** 1.5),
      Math.round(60 * level ** 2.5),
    ];
    await this.env.DEVICE.pioWs2812Update(Array(NUM_LEDS).fill(color));
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
