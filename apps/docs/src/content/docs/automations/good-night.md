---
title: Good night button
description: "One button at the bed turns the light off and closes the garage. Parts, wiring for each board and the script."
sidebar:
  order: 26
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

One button at the bed turns the light off and closes the garage.

It calls the scripts of the two other boards. When one of them is offline, the other still does its part, and the log tells what failed. To add more boards, copy one line of `goodNight` for each. Make sure that your garage door motor stops when something is in the way.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Push button

## Other boards

Install these first, on other devices of the same project:

- The board with the lamp: [Light switch](/automations/light-switch/), [LED strip dimmer](/automations/led-dimmer/), or [Motion light](/automations/motion-light/). `LIGHT_DEVICE` in the script is the name of that device.
- The board at the garage: [Garage door](/automations/garage-door/). `GARAGE_DEVICE` in the script is the name of that device.

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Button, one leg | 2 | 2 | 18 | 2 | 5 | 5 |

- Button: the other leg to GND.

## Script

In the dashboard, open **Gallery** and choose **Good night button**. It puts in the pins of your board, the names of the other devices and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const BUTTON_PIN = 2;

const LIGHT_DEVICE = "light-switch"; // the board with the lamp
const GARAGE_DEVICE = "garage-door"; // the board at the garage

type Env = UserWorkerEnv<{
  [LIGHT_DEVICE]: { setLight(on: boolean): Promise<void> };
  [GARAGE_DEVICE]: { setDoor(open: boolean): Promise<void> };
}>;

export class GoodNight extends DeviceEntrypoint<Env> {
  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "button_event" && message.payload.event === "click") {
      await this.goodNight();
    }
  }

  async goodNight() {
    const { DEVICES } = this.env;
    // When one board is offline, the other still does its part.
    const results = await Promise.allSettled([
      DEVICES[LIGHT_DEVICE].setLight(false),
      DEVICES[GARAGE_DEVICE].setDoor(false),
    ]);
    for (const result of results) {
      if (result.status === "rejected") console.error(String(result.reason));
    }
    console.log("Good night");
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
