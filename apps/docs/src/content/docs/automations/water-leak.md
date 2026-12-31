---
title: Water leak
description: "Closes the water and sends a message when the floor gets wet. Parts, wiring for each board and the script."
sidebar:
  order: 18
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Closes the water and sends a message when the floor gets wet.

The board closes the valve by itself, also without the server. The water stays closed until you press **Open the water**, which refuses while the sensor is wet.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Water leak sensor module with a digital output
- Relay module (3.3 V input)
- Motor or solenoid valve that closes with power

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Leak sensor, DO | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module of the valve, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- Leak sensor: VCC to 3V3, GND to GND.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Water leak**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const LEAK_PIN = 2; // low when the sensor is wet
const VALVE_PIN = 3; // high closes the water

export class WaterLeak extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board closes the valve by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      { when: { pin: LEAK_PIN, event: "low" }, set: { pin: VALVE_PIN, state: "high" } },
    ]);
    const valve = await this.env.DEVICE.getPinState(VALVE_PIN, "digital");
    if (valve.type === "pin_state_update") {
      await this.report(valve.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "local_rule") await this.report(true);
  }

  /** For the leak sensors on other boards. */
  async closeWater() {
    await this.env.DEVICE.setGpioState(VALVE_PIN, "high");
    await this.report(true);
  }

  /** Call it after you dried the sensor. */
  async openWater() {
    const sensor = await this.env.DEVICE.getPinState(LEAK_PIN, "digital");
    if (sensor.type === "pin_state_update" && sensor.payload.value === "low") {
      throw new Error("The sensor is still wet");
    }
    await this.env.DEVICE.setGpioState(VALVE_PIN, "low");
    await this.report(false);
  }

  private async report(leak: boolean) {
    await this.env.DEVICE.emitState("leak", leak);
    if (leak) console.warn("Water leak: the valve is closed");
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
    "water-leak": {
      main: "./src/devices/main.ts",
      className: "WaterLeak",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "Water leak",
          entity_id: "leak",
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
