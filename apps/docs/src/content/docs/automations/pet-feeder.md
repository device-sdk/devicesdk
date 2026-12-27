---
title: Pet feeder
description: "Gives your pet a portion of food twice a day, or when you press the button. Parts, wiring for each board and the script."
sidebar:
  order: 22
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Gives your pet a portion of food twice a day, or when you press the button.

A servo opens the flap for a moment, at 8:00 and 19:00 in your time zone. A meal that passes while the board is offline is skipped, so do not depend on it when you travel.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Servo motor (SG90 or MG996R)
- Push button
- 5 V power supply
- Food container with a flap

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Servo, signal | 2 | 2 | 18 | 2 | 5 | 5 |
| Button, one leg | 3 | 3 | 19 | 5 | 6 | 6 |

- Servo: power to the 5 V supply, GND to the supply and to GND of the board.
- Button: the other leg to GND.

## Script

In the dashboard, open **Gallery** and choose **Pet feeder**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const SERVO_PIN = 2;
const BUTTON_PIN = 3;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const CLOSED_ANGLE = 0;
const OPEN_ANGLE = 90;
const OPEN_MS = 800; // longer is a bigger portion

export class PetFeeder extends DeviceEntrypoint {
  crons = {
    breakfast: `CRON_TZ=${TIME_ZONE} 0 8 * * *`,
    dinner: `CRON_TZ=${TIME_ZONE} 0 19 * * *`,
  };

  async onDeviceConnect() {
    await this.env.DEVICE.setServo(SERVO_PIN, CLOSED_ANGLE);
    await this.env.DEVICE.configureButton(BUTTON_PIN);
  }

  async onCron() {
    await this.feed();
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "button_event" && message.payload.event === "click") {
      await this.feed();
    }
  }

  async feed() {
    try {
      await this.env.DEVICE.setServo(SERVO_PIN, OPEN_ANGLE);
      await new Promise((done) => setTimeout(done, OPEN_MS));
    } finally {
      await this.env.DEVICE.setServo(SERVO_PIN, CLOSED_ANGLE);
    }
    await this.env.DEVICE.emitState("last_meal", new Date().toISOString());
    console.log("One portion");
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
