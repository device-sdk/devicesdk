---
title: Door left open
description: "Tells you when a door, window or fridge stays open for ten minutes. Parts, wiring for each board and the script."
sidebar:
  order: 15
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Tells you when a door, window or fridge stays open for ten minutes.

The script only reports the door. The time and the message are in the alert, so you can change them without a deploy.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Magnetic door sensor (reed switch)

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Door sensor, one wire | 2 | 2 | 18 | 2 | 5 | 5 |

- Door sensor: the other wire to GND.

## Script

In the dashboard, open **Gallery** and choose **Door left open**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const DOOR_PIN = 2; // low while the magnet is at the sensor

export class DoorAlert extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.configureGpioInputMonitoring(DOOR_PIN, true, "up", 50);
    // Changes arrive in onMessage; this is how the door is now.
    const door = await this.env.DEVICE.getPinState(DOOR_PIN, "digital");
    if (door.type === "pin_state_update") {
      await this.report(door.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "gpio_state_changed" && message.payload.pin === DOOR_PIN) {
      await this.report(message.payload.state === "high");
    }
  }

  private async report(open: boolean) {
    await this.env.DEVICE.emitState("door", open);
    console.log(open ? "Door open" : "Door closed");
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
    "door-alert": {
      main: "./src/devices/main.ts",
      className: "DoorAlert",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "The door is open",
          entity_id: "door",
          condition: "equals",
          value: true,
          for_seconds: 600, // 10 minutes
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
