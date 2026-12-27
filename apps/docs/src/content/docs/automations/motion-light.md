---
title: Motion light
description: "Turns a lamp on when somebody comes in and it is dark, and off a few minutes after the last movement. Parts, wiring for each board and the script."
sidebar:
  order: 5
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Turns a lamp on when somebody comes in and it is dark, and off a few minutes after the last movement.

The light sensor is only read while the lamp is off. Otherwise the lamp would count as daylight. Change `DARK_BELOW` if the lamp comes on too early or too late.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- PIR motion sensor (HC-SR501)
- Light-dependent resistor and a 10 kOhm resistor
- Relay module (3.3 V input)
- Lamp

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| PIR sensor, OUT | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module, IN | 3 | 3 | 19 | 5 | 6 | 6 |
| Between the light-dependent resistor and the 10 kOhm resistor | 26 | 26 | 32 | 1 | 3 | 1 |

- PIR sensor: VCC to 5V (VBUS on a Pico), GND to GND.
- Light-dependent resistor: the other leg to 3V3. The 10 kOhm resistor: the other leg to GND.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Motion light**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const MOTION_PIN = 2;
const RELAY_PIN = 3;
const LIGHT_SENSOR_PIN = 26;

const MINUTES_ON = 3;
const DARK_BELOW = 1200; // 0 is dark, 4095 is bright

export class MotionLight extends DeviceEntrypoint {
  crons = { everyMinute: "* * * * *" };
  private minutesLeft = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(MOTION_PIN, true, "down");
    await this.setLight(false);
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "gpio_state_changed") return;
    if (message.payload.pin !== MOTION_PIN) return;
    const motion = message.payload.state === "high";
    await this.env.DEVICE.emitState("motion", motion);
    if (!motion) return;
    // With the light on, the sensor sees the lamp and not the daylight.
    if (this.minutesLeft > 0) this.minutesLeft = MINUTES_ON;
    else if (await this.isDark()) await this.setLight(true);
  }

  async onCron() {
    if (this.minutesLeft === 0) return;
    const motion = await this.env.DEVICE.getPinState(MOTION_PIN, "digital");
    if (motion.type === "pin_state_update" && motion.payload.value === "high") {
      this.minutesLeft = MINUTES_ON;
      return;
    }
    this.minutesLeft--;
    if (this.minutesLeft === 0) await this.setLight(false);
  }

  async setLight(on: boolean) {
    this.minutesLeft = on ? MINUTES_ON : 0;
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }

  private async isDark() {
    const light = await this.env.DEVICE.getPinState(LIGHT_SENSOR_PIN, "analog");
    if (light.type !== "pin_state_update") return true;
    return Number(light.payload.value) < DARK_BELOW;
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
