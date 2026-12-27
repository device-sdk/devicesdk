---
title: ESP32-S3
description: ESP32-S3 pins, reserved pins, buses, limits and flashing for DeviceSDK, and which pins the memory of the module takes.
sidebar:
  order: 999
---

The ESP32-S3 has two fast cores, more pins and more free memory than the other ESP32 boards. It needs firmware 1.1.0. In `devicesdk.ts` its `deviceType` is `"esp32s3"`.

This firmware was tested in an emulator, not yet on a real board. See the [support matrix](/hardware/support-matrix/).

## Specs

| | |
|---|---|
| Chip | ESP32-S3, two Xtensa LX7 cores at up to 240 MHz |
| Memory | 512 KB RAM, 4 to 16 MB flash. The firmware uses 4 MB, and no PSRAM |
| Wi-Fi | 2.4 GHz |
| Logic level | 3.3 V |
| Firmware updates | [Over the network](/guides/updating-firmware/), or USB |

## Pin mapping

Use the GPIO number. The onboard LED of most boards is a WS2812 on GPIO 48, which you turn on and off as pin `99`:

```typescript
await this.env.DEVICE.setGpioState(99, "high"); // onboard LED
await this.env.DEVICE.setGpioState(4, "high"); // GPIO 4
```

| Pins | Use |
|---|---|
| 1, 2, 4-18, 21, 38-42, 47, 48 | Free for your project |
| 1-10 | Analog inputs |
| 33-37 | Free, but not on modules with 8 MB of PSRAM (the name ends in `R8`) |
| 0, 3, 45, 46 | Read by the chip when it starts. Avoid them for buttons and sensors |
| 19, 20 | USB on many boards |
| 43, 44 | Reserved for the serial port |
| 26-32 | Reserved for the memory |

Not every board has all of them: check its pinout.

If pin `99` does nothing, the LED of your board is on another pin. The ESP32-S3-DevKitC-1 v1.1 has it on GPIO 38. Use it as an [LED strip](/guides/addressable-leds/) with one LED on that pin.

## Feature support

- GPIO output, input, input monitoring and buttons
- PWM and servos, up to 8 pins at a time
- Analog input on GPIO 1-10
- I2C, two buses
- SPI, one bus at a time
- UART, ports 1 and 2
- OLED displays with an SSD1306 or SH1106 controller
- WS2812 LED strips, up to 291 LEDs
- DS18B20, DHT11 and DHT22 sensors, on GPIO 0-28
- Pulse counters and encoders, up to 8
- Fail-safe outputs, up to 16
- [Local rules](/guides/local-rules/), up to 16
- [Offline readings](/guides/offline-readings/), up to 8
- [Deep sleep](/guides/battery/) and [Wi-Fi setup from a phone](/guides/wifi-setup/)
- Chip temperature, watchdog and reboot

## Limits

- **PWM.** Up to four different frequencies at the same time.
- **Analog.** A read of a pin that is not an analog input returns `0` instead of an error.
- **SPI.** Buses 0 and 1 use the same hardware, so configure only one.
- **LED strip.** When you configure a strip on another pin, pin `99` stops working.
- **I2C.** Configure the bus first. Without that, a scan finds nothing.
- **Input monitoring.** The board looks at the pins every 5 ms and ignores changes shorter than 10 ms. Use a [counter](/concepts/device-api/#counters) for those.

## Flashing

Plug the board into USB and run the command with the name of the device in `devicesdk.ts`:

```bash
pip install esptool
devicesdk flash my-device
```

Many boards have two USB sockets. Both work; use the one named `UART` or `COM` if the board does not answer on the other. If it still does not answer, put it in [boot mode](/cli/flash/#boot-mode-manual-reset) by hand. On Linux your user needs [permission for the serial port](/cli/flash/#serial-port-permissions-linux).
