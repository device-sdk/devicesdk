---
title: Light switch
description: "A button on the wall and a switch on your phone control the same lamp. The button also works without the server. Parts, wiring for each board and the script."
sidebar:
  order: 3
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

A button on the wall and a switch on your phone control the same lamp. The button also works without the server.

The board follows the button by itself, so the light works when the server or the Wi-Fi is down. Each click also updates the switch in the dashboard.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Push button
- Relay module (3.3 V input)
- Lamp

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Button, one leg | 2 | 2 | 18 | 2 | 5 | 5 |
| Relay module, IN | 3 | 3 | 19 | 5 | 6 | 6 |

- Button: the other leg to GND.
- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.

## Script

In the dashboard, open **Gallery** and choose **Light switch**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

const BUTTON_PIN = 2;
const RELAY_PIN = 3;

export class LightSwitch extends DeviceEntrypoint {
  async onDeviceConnect() {
    // The board follows this rule by itself, also without the server.
    await this.env.DEVICE.setLocalRules([
      {
        when: { pin: BUTTON_PIN, event: "click" },
        set: { pin: RELAY_PIN, state: "toggle" },
      },
    ]);
    // Somebody can have used the button while the server was away.
    await this.env.DEVICE.emitState("light", await this.isOn());
  }

  async onMessage(message: DeviceResponse) {
    if (message.type === "local_rule") {
      await this.env.DEVICE.emitState("light", message.payload.state === "high");
    }
  }

  async setLight(on: boolean) {
    await this.env.DEVICE.setGpioState(RELAY_PIN, on ? "high" : "low");
    await this.env.DEVICE.emitState("light", on);
  }

  async toggleLight() {
    await this.setLight(!(await this.isOn()));
  }

  private async isOn() {
    const relay = await this.env.DEVICE.getPinState(RELAY_PIN, "digital");
    return relay.type === "pin_state_update" && relay.payload.value === "high";
  }
}
```

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
