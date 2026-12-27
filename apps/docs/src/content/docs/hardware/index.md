---
title: Hardware Compatibility
description: Compare the supported boards (Pico W, Pico 2 W, ESP32, ESP32-C3, ESP32-C61, ESP32-S3) by feature, pin limits, buses, LED and firmware updates.
sidebar:
  order: 0
---

DeviceSDK runs on six Wi-Fi boards. Use this page to choose one, then open its page for pins, limits and flashing.

## Supported boards

- **[Raspberry Pi Pico W](/hardware/pico-w/)** RP2040 board with two I2C, two SPI and two UART buses, and support for LED strips.
- **[Raspberry Pi Pico 2W](/hardware/pico-2w/)** RP2350 board with the same pins as the Pico W, a faster chip and more memory.
- **[ESP32](/hardware/esp32/)** Classic dual-core board with the most pins and analog inputs, but no LED strips or chip temperature.
- **[ESP32-C3](/hardware/esp32-c3/)** Small, cheap board that also comes with a built-in 0.42 inch OLED.
- **[ESP32-C61](/hardware/esp32-c61/)** Wi-Fi 6 board, the one that we test every release on.
- **[ESP32-S3](/hardware/esp32-s3/)** Dual-core board with many pins, the most free memory, and support for LED strips.
- **[Support Matrix](/hardware/support-matrix/)** What was compiled, tested without hardware and tested on a real board.

Which one to choose:

- **A battery:** an ESP32 of any type. The Pico firmware has no [deep sleep](/guides/battery/).
- **An LED strip:** any board except the classic ESP32.
- **Two I2C buses:** Pico W, Pico 2 W, ESP32 or ESP32-S3.
- **Two SPI buses:** Pico W or Pico 2 W.
- **Many pins:** ESP32-S3 or ESP32.

Other chips, such as the ESP32-S2 and the ESP32-C6, are not supported.

## Feature support matrix

| Feature | Pico W, Pico 2 W | ESP32 | ESP32-C3 | ESP32-C61 | ESP32-S3 |
|---|---|---|---|---|---|
| GPIO output, input and monitoring | Yes | Yes | Yes | Yes | Yes |
| [PWM and servos](/concepts/device-api/#pwm) | Any GPIO | 8 pins at a time | 6 pins at a time | 6 pins at a time | 8 pins at a time |
| Analog input (0 to 4095) | GP26-GP28 | GPIO 32-39 | GPIO 0-4 | GPIO 1, 3, 4, 5 | GPIO 1-10 |
| [I2C](/guides/using-i2c/) buses | 0 and 1 | 0 and 1 | 0 | 0 | 0 and 1 |
| [SPI](/guides/using-spi/) buses | 0 and 1 | One at a time | 0 | 0, instead of the LED | One at a time |
| [UART](/guides/using-uart/) ports | 0 and 1 | 1 and 2 | 1 | 1 and 2 | 1 and 2 |
| [OLED display](/recipes/oled-live-data/) (SSD1306, SH1106) | Yes | Yes | Yes | Yes | Yes |
| [LED strip](/guides/addressable-leds/) (WS2812) | Up to 256 LEDs | No | Up to 291 LEDs | Up to 291 LEDs | Up to 291 LEDs |
| [DS18B20 and DHT sensors](/recipes/ds18b20-probe/) | Yes | Yes | Yes | Yes | Yes |
| [Pulse counters and encoders](/concepts/device-api/#counters) | Up to 8 | Up to 8 | Up to 8 | Up to 8 | Up to 8 |
| [Fail-safe outputs](/concepts/device-api/#fail-safe-outputs) | Up to 16 | Up to 16 | Up to 16 | Up to 16 | Up to 16 |
| [Local rules](/guides/local-rules/) | Up to 16 | Up to 16 | Up to 16 | Up to 16 | Up to 16 |
| [Offline readings](/guides/offline-readings/) | Up to 8 | Up to 8 | Up to 8 | Up to 8 | Up to 8 |
| Chip temperature | Yes | No | Yes | Yes | Yes |
| Watchdog | 5 to 8 s, cannot be turned off | From 1 s | From 1 s | From 1 s | From 1 s |
| [Deep sleep](/guides/battery/) | No | Yes | Yes | Yes | Yes |
| [Wi-Fi setup from a phone](/guides/wifi-setup/) | Yes | Yes | Yes | Yes | Yes |
| [Firmware updates over the network](/guides/updating-firmware/) | Yes | Yes | Yes | Yes | Yes |
| Onboard LED | Pin 99 | Pin 99 | Pin 99 | Pin 99 | Pin 99 |

A command that the firmware of a board does not have fails at once with [`command_not_supported`](/errors/command_not_supported/).

## Onboard LED

Pin `99`, exported as `OnboardLED` from `@devicesdk/core`, is the onboard LED of every board. On an ESP32 it needs firmware 1.1.0. On the classic ESP32 it is GPIO 2, where most of these boards have the LED; some have none.

After a restart the LED blinks once when the board starts, twice when it is on the Wi-Fi and three times when it is connected to your server.

## What you need

- A supported board.
- A USB cable that carries data. Many charging cables do not.
- A 2.4 GHz Wi-Fi network from which the board can reach your DeviceSDK server.
- For an ESP32, `esptool` on the computer that flashes it (`pip install esptool`), or Chrome or Edge to [flash from the dashboard](/cli/flash/#flash-from-the-dashboard).

All pins work at 3.3 V. A 5 V signal on an input can damage the board.

## When you need to flash

Flash a board over USB once. After that, [`devicesdk deploy`](/cli/deploy/) updates your script and [`devicesdk ota`](/guides/updating-firmware/) updates the firmware, both over the network.

## Troubleshooting

### The board does not flash

- Use another USB cable or port. The cable must carry data.
- **Pico:** hold BOOTSEL while you plug in the cable.
- **ESP32:** see [serial port permissions](/cli/flash/#serial-port-permissions-linux) and [boot mode](/cli/flash/#boot-mode-manual-reset).

### The board does not connect

Count the blinks of the LED after a restart. One group of one blink means that it cannot join the Wi-Fi: check the name, the password and that the network is 2.4 GHz. If it also blinks twice, it has Wi-Fi but cannot reach the server: check the server address that you used in `devicesdk flash`.

### A pin does nothing

- Use the GPIO number, not the position of the pin on the board.
- Check that the pin is not reserved on the page of your board.
- Run `devicesdk logs --tail`. The board reports a refused pin as a `command_error`, which your script receives in `onMessage`.

## Next steps

- [Quickstart](/quickstart/) - flash a board and deploy a script.
- [Cookbook](/recipes/) - complete examples with wiring.
- [Device API reference](/concepts/device-api/) - every method that controls the hardware.
