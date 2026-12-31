---
title: Wireless light switch
description: "A button in any room that switches a lamp on another board, without a wire between them. Parts, wiring for each board and the script."
sidebar:
  order: 23
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

A button in any room that switches a lamp on another board, without a wire between them.

Each click goes to your server, which switches the other board. So this button needs the server and the Wi-Fi, and the button of the lamp itself does not. The two boards never talk to each other.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Push button

## Other boards

Install these first, on other devices of the same project:

- The board with the lamp: [Light switch](/automations/light-switch/) or [LED strip dimmer](/automations/led-dimmer/). `LIGHT_DEVICE` in the script is the name of that device.

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Button, one leg | 2 | 2 | 18 | 2 | 5 | 5 |

- Button: the other leg to GND.

## Script

In the dashboard, open **Gallery** and choose **Wireless light switch**. It puts in the pins of your board, the names of the other devices and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import {
  DeviceEntrypoint,
  type DeviceResponse,
  type UserWorkerEnv,
} from "@devicesdk/core";

const BUTTON_PIN = 2;

const LIGHT_DEVICE = "light-switch"; // the board with the lamp

type Env = UserWorkerEnv<{
  [LIGHT_DEVICE]: { toggleLight(): Promise<void> };
}>;

export class WirelessSwitch extends DeviceEntrypoint<Env> {
  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "button_event" || message.payload.event !== "click") return;
    try {
      await this.env.DEVICES[LIGHT_DEVICE].toggleLight();
    } catch (error) {
      console.error(`${LIGHT_DEVICE}: ${error}`);
    }
  }
}
```

## Next steps

- [All automations](/automations/)
- [Device API](/concepts/device-api/) - everything that a script can do
