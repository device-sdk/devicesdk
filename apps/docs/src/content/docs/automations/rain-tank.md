---
title: Water tank
description: "Fills a tank when it is empty and stops the pump when it is full. It works without the server. Parts, wiring for each board and the script."
sidebar:
  order: 14
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Fills a tank when it is empty and stops the pump when it is full. It works without the server.

The board follows both float switches by itself. The pump also stops after 30 minutes, in case a float is stuck.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- 2 float switches
- Relay module (3.3 V input)
- Pump

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Float switch at the bottom, one wire | 2 | 2 | 18 | 2 | 5 | 5 |
| Float switch at the top, one wire | 3 | 3 | 19 | 5 | 6 | 6 |
| Relay module of the pump, IN | 6 | 6 | 23 | 6 | 7 | 7 |

- Float switches: the other wire to GND. Mount them so that each one is closed while it is in the water.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Water tank**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const LOW_FLOAT_PIN = 2; // closed (low) while there is water at the bottom
const HIGH_FLOAT_PIN = 3; // closed (low) when the tank is full
const PUMP_PIN = 6;

const MAX_MINUTES = 30; // stops the pump when a float is stuck

export class RainTank extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board follows these rules by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      {
        when: { pin: LOW_FLOAT_PIN, event: "high" },
        set: { pin: PUMP_PIN, state: "high", forMs: MAX_MINUTES * 60_000 },
      },
      {
        when: { pin: HIGH_FLOAT_PIN, event: "low" },
        set: { pin: PUMP_PIN, state: "low" },
      },
    ]);
    const pump = await this.env.DEVICE.getPinState(PUMP_PIN, "digital");
    if (pump.type === "pin_state_update") {
      await this.env.DEVICE.emitState("pump", pump.payload.value === "high");
    }
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "local_rule") return;
    const filling = message.payload.state === "high";
    if (!filling && message.payload.rule === 0) {
      console.warn(`Not full after ${MAX_MINUTES} minutes: check the floats`);
    }
    await this.env.DEVICE.emitState("pump", filling);
    console.log(filling ? "Pump on" : "Pump off");
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
