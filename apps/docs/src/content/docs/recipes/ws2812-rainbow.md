---
title: How do I drive a WS2812 strip with a rainbow effect?
description: Animate a rainbow on a WS2812 (NeoPixel) strip with pioWs2812Configure, pioWs2812Update and a timer, with wiring and brightness limit.
sidebar:
  order: 50
---

A rainbow that moves along a strip of 30 WS2812 (NeoPixel) LEDs. It works on a Pico W, Pico 2 W, ESP32-C3, ESP32-C61 and ESP32-S3, but not on the classic ESP32.

## Wiring

For a Pico W:

| Strip | Connect to |
|---|---|
| 5V | 5 V supply |
| GND | GND of the supply and GND of the Pico |
| DIN | GP2 (pin 4) |

For up to 8 LEDs you can take the 5 V from the VBUS pin of the Pico. For more, use a separate supply: at the brightness of this recipe, 30 LEDs need less than 0.5 A, and at full white 1.8 A.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "rainbow-strip",
  devices: {
    main: {
      className: "Rainbow",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const LED_PIN = 2;
const NUM_LEDS = 30;
const BRIGHTNESS = 0.2; // 0 to 1
const FRAME_MS = 100;

export class Rainbow extends DeviceEntrypoint {
  private timer?: ReturnType<typeof setInterval>;
  private offset = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.draw().catch((error) => console.warn(`Frame skipped: ${error}`));
    }, FRAME_MS);
    console.log("Rainbow started");
  }

  async onDeviceDisconnect() {
    clearInterval(this.timer);
  }

  private async draw() {
    this.offset = (this.offset + 5) % 360;
    const pixels = Array.from({ length: NUM_LEDS }, (_, i) =>
      hueToRgb((this.offset + (i * 360) / NUM_LEDS) % 360),
    );
    await this.env.DEVICE.pioWs2812Update(pixels);
  }
}

/** Color of a hue from 0 to 360: 0 is red, 120 green, 240 blue. */
function hueToRgb(hue: number): [number, number, number] {
  const channel = (shift: number) => {
    const k = (shift + hue / 60) % 6;
    const level = 1 - Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(level * 255 * BRIGHTNESS);
  };
  return [channel(5), channel(3), channel(1)];
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

The strip shows the rainbow as soon as the board connects, and it goes around once in about 7 seconds.

## Change it

- **Speed:** the `5` in `draw` is how far the colors move in each frame.
- **Smoothness:** lower `FRAME_MS`. Each frame travels over your network, so stay above about 30 ms.
- **Brightness:** `BRIGHTNESS`. Higher values need a stronger supply.

The timer, and not a cron, makes the animation: a cron runs at most once a minute.

## Problems

- **Only the first LEDs light up.** `NUM_LEDS` is lower than the number on your strip.
- **Nothing lights up.** Use the end of the strip marked DIN, and connect the GND of the supply to the board.
- **The colors flicker.** Use a short data wire with a 330 ohm resistor. See [wiring](/guides/addressable-leds/#wiring).

## Next steps

- [Addressable LEDs](/guides/addressable-leds/) - limits for each board, and the onboard LED.
- [Home Assistant](/guides/home-assistant/#supported-entity-types) - control the strip as a light, without a script for its colors.
