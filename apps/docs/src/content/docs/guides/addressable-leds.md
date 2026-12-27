---
title: Addressable LEDs
description: Drive WS2812 (NeoPixel) LED strips with pioWs2812Configure and pioWs2812Update - wiring, power, limits per board and an animation.
sidebar:
  order: 999
---

Addressable LEDs, sold as WS2812 or NeoPixel, are RGB LEDs in a strip that share one data wire. You give each LED its own color and need only one GPIO pin.

## Which boards support LED strips

| Board | LED strips | Number of LEDs |
|---|---|---|
| Pico W, Pico 2 W | Yes | Up to 256 |
| ESP32-C3, ESP32-C61, ESP32-S3 | Yes | Up to 291 |
| ESP32 (classic) | No, the commands fail with [`command_not_supported`](/errors/command_not_supported/) | |

A device has one strip at a time. The methods start with `pio` on every board, although only the Pico uses its PIO hardware for them.

The limits are for one update of the whole strip with any colors.

## Wiring

| Strip | Connect to |
|---|---|
| 5V | 5 V supply |
| GND | GND of the supply **and** GND of the board |
| DIN | A free GPIO, for example GP2, through a 330 ohm resistor |

Use the end of the strip marked DIN; the other end is the output.

Each LED can take up to 60 mA at full white:

- For up to 8 LEDs, the 5 V pin of the board (VBUS on a Pico) is enough.
- For more, use a separate 5 V supply. 30 LEDs at full white need 1.8 A.
- For long strips, put a 1000 uF capacitor between 5V and GND, close to the strip.

If the strip flickers or shows wrong colors, the 3.3 V signal of the board may be too low for it: use a level shifter to 5 V, or a shorter data wire.

## Set the colors

Configure the strip once, in `onDeviceConnect`, and then send the colors of all the LEDs in one update:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

type Color = [red: number, green: number, blue: number];

const LED_PIN = 2;
const NUM_LEDS = 16;

export class Strip extends DeviceEntrypoint {
  async onDeviceConnect() {
    await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
    await this.fill([0, 0, 80]); // dim blue
  }

  /** Other devices and Home Assistant can call this too. */
  async fill(color: Color) {
    const pixels = Array.from({ length: NUM_LEDS }, (): Color => color);
    await this.env.DEVICE.pioWs2812Update(pixels);
  }
}
```

- `pioWs2812Configure(pin, numLeds)` prepares the pin.
- `pioWs2812Update(pixels)` takes one `[red, green, blue]` for each LED, from 0 to 255. Send as many as you configured: an ESP32 refuses another number.

Neither method waits for the board. When it refuses a command, `onMessage` receives a `command_error`.

## Animate a strip

Use a timer in your script. Start it in `onDeviceConnect`, stop it in `onDeviceDisconnect`, and do not wait in a loop: crons and messages would wait for that loop too.

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

type Color = [red: number, green: number, blue: number];

const LED_PIN = 2;
const NUM_LEDS = 16;

/** A dot that runs along the strip. */
export class Runner extends DeviceEntrypoint {
  private timer?: ReturnType<typeof setInterval>;
  private position = 0;

  async onDeviceConnect() {
    await this.env.DEVICE.pioWs2812Configure(LED_PIN, NUM_LEDS);
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.draw().catch((error) => console.warn(`Frame skipped: ${error}`));
    }, 100);
  }

  async onDeviceDisconnect() {
    clearInterval(this.timer);
  }

  private async draw() {
    this.position = (this.position + 1) % NUM_LEDS;
    const pixels = Array.from(
      { length: NUM_LEDS },
      (_, i): Color => (i === this.position ? [80, 40, 0] : [0, 0, 0]),
    );
    await this.env.DEVICE.pioWs2812Update(pixels);
  }
}
```

Each frame travels over your network, so 10 per second is a good start. The [rainbow recipe](/recipes/ws2812-rainbow/) is a complete project.

## The onboard LED and the strip

On the ESP32-C3, ESP32-C61 and ESP32-S3 the onboard LED is a WS2812 too, used as pin `99`. When you configure a strip on another pin, pin `99` stops working. To set the color of the onboard LED, configure a strip of one LED on GPIO 8, or GPIO 48 on the ESP32-S3.

On the Pico the onboard LED is separate, and pin `99` keeps working.

## Test a strip from the terminal

Open [`devicesdk inspect`](/cli/inspect/) and type the commands:

```bash
devicesdk inspect my-device
```

```text
ws2812 configure 2 16
ws2812 fill 80 0 0 16
ws2812 fill 0 0 0 16
```

`ws2812 fill <red> <green> <blue> <leds>` gives all the LEDs the same color.

## Next steps

- [Rainbow strip](/recipes/ws2812-rainbow/) - a complete animated project.
- [Home Assistant](/guides/home-assistant/#supported-entity-types) - the strip as a light, without code.
