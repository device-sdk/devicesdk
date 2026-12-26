---
title: How do I show live data on a small OLED?
description: Wire an SSD1306 or SH1106 I2C OLED, draw text with the SSD1306 class and toDisplayCommand, and update it every minute.
sidebar:
  order: 60
---

Small OLED displays with an SSD1306 chip (128x64 or 128x32) are cheap and need four wires. This recipe shows the temperature of the chip and the time, and updates them every minute.

## Wiring

For a Pico W:

| OLED | Pico W |
|---|---|
| VCC | 3V3 (pin 36) |
| GND | GND |
| SDA | GP0 (pin 1) |
| SCL | GP1 (pin 2) |

An I2C sensor such as the [BME280](/recipes/read-bme280/) can use the same two pins at the same time.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "oled-display",
  devices: {
    main: {
      className: "OledDisplay",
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
import { Pico } from "@devicesdk/core/devices/pico";
import { SSD1306 } from "@devicesdk/core/i2c";

export class OledDisplay extends DeviceEntrypoint {
  crons = { update: "* * * * *" }; // every minute
  private display = new SSD1306({ address: "0x3C", width: 128, height: 64 });

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand(
      Pico.i2c({ bus: 0, sda_pin: 0, scl_pin: 1, frequency: 400_000 }),
    );
    await this.draw(true);
  }

  async onCron() {
    await this.draw(false);
  }

  /** `init` starts the display; it is needed once after each connection. */
  private async draw(init: boolean) {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    const time = new Date().toISOString().slice(11, 16);

    this.display
      .clear()
      .drawText(0, 0, "DeviceSDK")
      .drawLine(0, 10, 127, 10)
      .drawText(0, 20, `Chip: ${reading.payload.celsius.toFixed(1)} C`)
      .drawText(0, 32, `Time: ${time} UTC`);
    await this.env.DEVICE.sendCommand(
      this.display.toDisplayCommand({ init }),
    );
  }
}
```

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

The display shows the title, a line, the temperature and the time as soon as the board connects.

## Drawing

You draw into memory and then send the whole picture with `toDisplayCommand`:

| Method | Draws |
|---|---|
| `clear()`, `fill()` | All pixels off, or on |
| `drawText(x, y, text)` | Text. Each character is 6 pixels wide and 8 high, so 21 fit in 128 pixels |
| `drawLine(x0, y0, x1, y1)` | A line |
| `drawRect(x, y, w, h, fill)` | A rectangle |
| `drawCircle(x, y, radius, fill)` | A circle |
| `setPixel(x, y)` | One pixel |

`x` and `y` start at 0 in the top left corner. The font has one size and only the basic characters: letters without accents, digits and signs. It has no `°`.

The first command, and each one with `init: true`, has the whole picture. The next ones have only the parts that have pixels, or had them before. Use one `SSD1306` object for the display: it remembers what the screen shows.

## Other displays

- **128x32:** set `height: 32`.
- **SH1106** (most 1.3 inch displays): add `controller: "sh1106"`.
- **0.42 inch, 72x40:** see [Boards with a 0.42 inch OLED](/hardware/esp32-c3/#boards-with-a-042-inch-oled).

## Problems

- **The screen stays dark.** Some displays have the address `0x3D`. [Scan the bus](/guides/using-i2c/#scan-for-devices) to see which one yours has.
- **There is noise at the edge, or the text is shifted.** The display has an SH1106 chip: set `controller`.

## Next steps

- [Read a BME280 sensor](/recipes/read-bme280/) - show the temperature of the room instead.
- [Emit state](/concepts/emit-state/) - the same values in the dashboard, with history.
