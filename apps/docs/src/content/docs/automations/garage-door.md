---
title: Garage door
description: "Open and close the garage from your phone. It closes by itself at 23:00. Parts, wiring for each board and the script."
sidebar:
  order: 16
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Open and close the garage from your phone. It closes by itself at 23:00.

The relay presses the button of your garage door motor for half a second. A sensor tells if the door is closed, so that closing a closed door does nothing. Make sure that your motor stops when something is in the way.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Magnetic door sensor (reed switch)
- Relay module (3.3 V input)

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Door sensor, one wire | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- Door sensor: the other wire to GND. It is closed while the door is closed.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.
- Relay: COM and NO to the two terminals for the wall button on the motor.

## Script

In the dashboard, open **Gallery** and choose **Garage door**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const DOOR_PIN = 2; // low while the door is closed
const RELAY_PIN = 3; // like a press of the wall button

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"

export class GarageDoor extends DeviceEntrypoint {
  crons = { night: `CRON_TZ=${TIME_ZONE} 0 23 * * *` }; // every day at 23:00

  async onDeviceConnect() {
    await this.env.DEVICE.configureFailsafe(5_000, { [RELAY_PIN]: "low" });
    await this.env.DEVICE.setGpioState(RELAY_PIN, "low");
    await this.env.DEVICE.configureGpioInputMonitoring(DOOR_PIN, true, "up", 50);
    await this.env.DEVICE.emitState("door", await this.isOpen());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === DOOR_PIN) {
      await this.env.DEVICE.emitState("door", message.payload.state === "high");
    }
  }

  async onCron() {
    if (await this.isOpen()) console.warn("The door was open at night: closing");
    await this.setDoor(false);
  }

  async setDoor(open: boolean) {
    if ((await this.isOpen()) !== open) await this.press();
  }

  private async press() {
    await this.env.DEVICE.setGpioState(RELAY_PIN, "high");
    await new Promise((done) => setTimeout(done, 500));
    await this.env.DEVICE.setGpioState(RELAY_PIN, "low");
  }

  private async isOpen() {
    const door = await this.env.DEVICE.getPinState(DOOR_PIN, "digital");
    return door.type === "pin_state_update" && door.payload.value === "high";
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
    "garage-door": {
      main: "./src/devices/main.ts",
      className: "GarageDoor",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "The garage is open",
          entity_id: "door",
          condition: "equals",
          value: true,
          for_seconds: 1800, // 30 minutes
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
