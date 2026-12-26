---
title: How do I toggle an LED with a button?
description: Wire a button to GP20, react to its clicks with configureButton, toggle the onboard LED and remember its state in KV.
sidebar:
  order: 20
---

Press a button and the onboard LED turns on; press it again and it turns off. The LED keeps its state after a restart. The same script works for a relay.

## Wiring

For a Pico W:

| Button | Pico W |
|---|---|
| One leg | GP20 (pin 26) |
| Other leg | GND |

No resistor is needed: the script turns on the pull-up resistor inside the chip.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "button-led",
  devices: {
    main: {
      className: "ButtonToggle",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import {
  DeviceEntrypoint,
  type DeviceResponse,
  OnboardLED,
} from "@devicesdk/core";

const BUTTON_PIN = 20;

export class ButtonToggle extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.configureButton(BUTTON_PIN, { doubleClickMs: 0 });
    const on = (await this.env.DEVICE.kv.get<boolean>("on")) ?? false;
    await this.env.DEVICE.setGpioState(OnboardLED, on ? "high" : "low");
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "button_event") return;
    if (message.payload.event !== "click") return;

    const on = !((await this.env.DEVICE.kv.get<boolean>("on")) ?? false);
    await this.env.DEVICE.setGpioState(OnboardLED, on ? "high" : "low");
    await this.env.DEVICE.kv.put("on", on);
    console.log("LED", on ? "on" : "off");
  }
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

`doubleClickMs: 0` makes the click arrive at once, because this script does not use double clicks. Each click toggles the LED and writes `LED on` or `LED off` to the log.

## Problems

- **Nothing happens.** Check that the button is on GP20 and GND. Many buttons have four legs, connected in pairs: use two diagonal ones.
- **The script fails with `command_not_supported`.** The board has old firmware: [update it](/guides/updating-firmware/).
- **On a classic ESP32** use GPIO 2 instead of `OnboardLED`, which it does not have.

## Next steps

- [Show it in Home Assistant](/recipes/sensor-to-home-assistant/) - the button as an entity.
- [Two devices](/recipes/two-devices-rpc/) - a button on one board, the lamp on another.
