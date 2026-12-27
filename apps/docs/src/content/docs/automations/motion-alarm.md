---
title: Motion alarm
description: "Sounds a siren and sends a message when something moves while you are away. Parts, wiring for each board and the script."
sidebar:
  order: 17
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Sounds a siren and sends a message when something moves while you are away.

Turn it on and off with a switch. The siren stops after two minutes. It is not a certified alarm system.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- PIR motion sensor (HC-SR501)
- Relay module (3.3 V input)
- 12 V siren and its power supply

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| PIR sensor, OUT | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module of the siren, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- PIR sensor: VCC to 5V (VBUS on a Pico), GND to GND.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Motion alarm**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const MOTION_PIN = 2;
const SIREN_PIN = 3;

const SIREN_MINUTES = 2;

export class MotionAlarm extends DeviceEntrypoint {
  crons = { everyMinute: "* * * * *" };
  private minutesLeft = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(300_000, { [SIREN_PIN]: "low" });
    await this.env.DEVICE.configureGpioInputMonitoring(MOTION_PIN, true, "down");
    await this.setSiren(false);
    await this.env.DEVICE.emitState("armed", await this.isArmed());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "gpio_state_changed") return;
    if (message.payload.pin !== MOTION_PIN || message.payload.state !== "high") return;
    if (!(await this.isArmed())) return;
    console.warn("Motion while the alarm is on");
    await this.setSiren(true);
  }

  async onCron() {
    if (this.minutesLeft === 0) return;
    this.minutesLeft--;
    if (this.minutesLeft === 0) await this.setSiren(false);
  }

  async setArmed(on: boolean) {
    await this.env.DEVICE.kv.put("armed", on);
    await this.env.DEVICE.emitState("armed", on);
    if (!on) await this.setSiren(false);
  }

  private async isArmed() {
    return (await this.env.DEVICE.kv.get<boolean>("armed")) ?? false;
  }

  private async setSiren(on: boolean) {
    this.minutesLeft = on ? SIREN_MINUTES : 0;
    await this.env.DEVICE.setGpioState(SIREN_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("alarm", on);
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
    "motion-alarm": {
      main: "./src/devices/main.ts",
      className: "MotionAlarm",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Motion at home",
          entity_id: "alarm",
          condition: "equals",
          value: true,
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
