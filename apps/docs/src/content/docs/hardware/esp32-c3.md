---
title: ESP32-C3
description: ESP32-C3 pins, reserved pins, buses, limits and flashing for DeviceSDK, and how to use boards with a built-in 0.42 inch OLED.
sidebar:
  order: 999
---

The ESP32-C3 is a small and cheap single-core board. Unlike the classic [ESP32](/hardware/esp32/), it drives WS2812 LED strips and reads its own temperature. In `devicesdk.ts` its `deviceType` is `"esp32c3"`.

## Specs

| | |
|---|---|
| Chip | ESP32-C3, one RISC-V core at 160 MHz |
| Memory | 400 KB RAM, 4 MB flash on most boards |
| Wi-Fi | 2.4 GHz |
| Logic level | 3.3 V |
| Firmware updates | [Over the network](/guides/updating-firmware/) from firmware 1.1.0, or USB |

## Pin mapping

Use the GPIO number. On the ESP32-C3-DevKitM-1 the onboard LED is a WS2812 on GPIO 8, which you turn on and off as pin `99`:

```typescript
await this.env.DEVICE.setGpioState(99, "high"); // onboard LED
await this.env.DEVICE.setGpioState(4, "high"); // GPIO 4
```

| Pins | Use |
|---|---|
| 0, 1, 3-7, 10 | Free for your project |
| 0-4 | Analog inputs |
| 2, 8, 9 | Read by the chip when it starts. Avoid them for buttons and sensors |
| 18, 19 | USB on many boards |
| 20, 21 | Reserved for the serial port |
| 12-17 | Reserved for the flash memory |

Not every board has all of them: check its pinout.

## Feature support

- GPIO output, input, input monitoring and buttons
- PWM and servos, up to 6 pins at a time
- Analog input on GPIO 0-4
- I2C, SPI (bus 0) and UART (port 1), one of each
- OLED displays with an SSD1306 or SH1106 controller
- WS2812 LED strips, up to 291 LEDs
- DS18B20, DHT11 and DHT22 sensors
- Pulse counters and encoders, up to 8
- Fail-safe outputs, up to 16
- [Local rules](/guides/local-rules/), up to 16
- [Offline readings](/guides/offline-readings/), up to 8
- [Deep sleep](/guides/battery/) and [Wi-Fi setup from a phone](/guides/wifi-setup/)
- Chip temperature, watchdog and reboot

## Limits

- **PWM.** Up to four different frequencies at the same time.
- **Analog.** A read of a pin that is not an analog input returns `0` instead of an error.
- **LED strip.** When you configure a strip on another pin, pin `99` stops working.
- **I2C.** Configure the bus first. Without that, a scan finds nothing.
- **Input monitoring.** The board looks at the pins every 5 ms and ignores changes shorter than 10 ms. Use a [counter](/concepts/device-api/#counters) for those.

## Boards with a 0.42 inch OLED

Some ESP32-C3 boards have a 72x40 OLED on I2C address `0x3C`, with SDA on GPIO 5 and SCL on GPIO 6. `SSD1306.esp32c3OledVariant()` has the right size and offset for it:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";
import { SSD1306 } from "@devicesdk/core/i2c";

export class OledBoard extends DeviceEntrypoint {
  private display = SSD1306.esp32c3OledVariant();

  async onDeviceConnect() {
    await this.env.DEVICE.sendCommand({
      type: "i2c_configure",
      payload: { bus: 0, sda_pin: 5, scl_pin: 6, frequency: 400_000 },
    });
    this.display.clear().drawText(0, 0, "Hello, C3!");
    await this.env.DEVICE.sendCommand(
      this.display.toDisplayCommand({ init: true }),
    );
  }
}
```

If the screen stays dark, swap `sda_pin` and `scl_pin`: some boards have them the other way around.

If the image is shifted or has a stripe on the left, the panel starts at another column. Create the display with another `columnOffset`; the usual values are 28, 30 and 32:

```typescript
private display = new SSD1306({ width: 72, height: 40, columnOffset: 30 });
```

## Flashing

Plug the board into USB and run the command with the name of the device in `devicesdk.ts`:

```bash
pip install esptool
devicesdk flash my-device
```

If the board does not answer, put it in [boot mode](/cli/flash/#boot-mode-manual-reset) by hand. On Linux your user needs [permission for the serial port](/cli/flash/#serial-port-permissions-linux).

## Next steps

- [Show live data on an OLED](/recipes/oled-live-data/) - drawing text and updating the screen.
- [Addressable LEDs](/guides/addressable-leds/) - colors on a WS2812 strip.
