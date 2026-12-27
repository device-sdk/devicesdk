---
title: ESP32
description: Classic ESP32 pins, reserved and input-only pins, buses, limits and USB flashing for DeviceSDK, and what it does not support.
sidebar:
  order: 999
---

The classic ESP32 (WROOM modules, ESP32-DevKitC) has two cores and more pins than the other boards. It has no LED strips and no chip temperature. In `devicesdk.ts` its `deviceType` is `"esp32"`.

## Specs

| | |
|---|---|
| Chip | ESP32, two Xtensa LX6 cores at up to 240 MHz |
| Memory | 520 KB RAM, 4 MB flash on most modules |
| Wi-Fi | 2.4 GHz |
| Logic level | 3.3 V |
| Firmware updates | [Over the network](/guides/updating-firmware/) from firmware 1.1.0, or USB |

## Pin mapping

Use the GPIO number. Most boards have an LED on GPIO 2:

```typescript
await this.env.DEVICE.setGpioState(2, "high");
```

| Pins | Use |
|---|---|
| 4, 5, 13, 14, 16-19, 21-23, 25-27, 32, 33 | Free for your project |
| 32-39 | Analog inputs |
| 34-39 | Input only, without internal pull resistors |
| 0, 2, 12, 15 | Read by the chip when it starts. Avoid them for buttons and sensors |
| 1, 3 | Reserved for the USB serial port |
| 6-11 | Reserved for the flash memory |

Not every board has all of them: check its pinout. Pin `99` is the same as GPIO 2.

## Feature support

- GPIO output, input, input monitoring and buttons
- PWM and servos, up to 8 pins at a time
- Analog input on GPIO 32-39
- I2C, two buses
- SPI, one bus at a time
- UART, ports 1 and 2
- OLED displays with an SSD1306 or SH1106 controller
- DS18B20, DHT11 and DHT22 sensors, on GPIO 0-28
- Pulse counters and encoders, up to 8
- Fail-safe outputs, up to 16
- [Local rules](/guides/local-rules/), up to 16
- [Offline readings](/guides/offline-readings/), up to 8
- [Deep sleep](/guides/battery/) and [Wi-Fi setup from a phone](/guides/wifi-setup/)
- Watchdog and reboot

It does not have:

- **LED strips (WS2812).** Use an [ESP32-C3](/hardware/esp32-c3/), an [ESP32-C61](/hardware/esp32-c61/) or a Pico.
- **Chip temperature.** `getTemperature()` fails. Use a [sensor](/guides/using-i2c/#sensor-drivers).

## Limits

- **PWM.** Up to four different frequencies at the same time.
- **Analog.** A read of a pin that is not an analog input returns `0` instead of an error.
- **SPI.** Buses 0 and 1 use the same hardware, so configure only one.
- **I2C.** Configure the bus first. Without that, a scan finds nothing.
- **Input monitoring.** The board looks at the pins every 5 ms and ignores changes shorter than 10 ms. Use a [counter](/concepts/device-api/#counters) for those.

## Flashing

Plug the board into USB and run the command with the name of the device in `devicesdk.ts`:

```bash
pip install esptool
devicesdk flash my-device
```

If you see "No serial data received", put the board in [boot mode](/cli/flash/#boot-mode-manual-reset) by hand. On Linux your user needs [permission for the serial port](/cli/flash/#serial-port-permissions-linux).
