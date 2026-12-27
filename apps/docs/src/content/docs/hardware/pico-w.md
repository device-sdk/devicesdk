---
title: Raspberry Pi Pico W
description: Pico W pins, reserved pins, valid I2C, SPI and UART pins, limits and flashing with BOOTSEL for DeviceSDK.
sidebar:
  order: 999
---

The Raspberry Pi Pico W has an RP2040 chip and 2.4 GHz Wi-Fi. In `devicesdk.ts` its `deviceType` is `"pico-w"`.

## Specs

| | |
|---|---|
| Chip | RP2040, two Arm Cortex-M0+ cores |
| Memory | 264 KB RAM, 2 MB flash |
| Wi-Fi | 2.4 GHz |
| Logic level | 3.3 V |
| Firmware updates | USB only |

## Pin mapping

Use the GP number of the pin: `15` is GP15. To set a GPIO pin high or low, use `setGpioState` in a script, or the command `set_gpio_state` in the API:

```typescript
await this.env.DEVICE.setGpioState(15, "high"); // GP15
await this.env.DEVICE.setGpioState(99, "high"); // onboard LED
```

| Pins | Use |
|---|---|
| GP0-GP22, GP26-GP28 | Free for your project |
| GP26, GP27, GP28 | Also analog inputs |
| `99` | Onboard LED, on or off only |
| GP23, GP24, GP25, GP29 | Reserved for the Wi-Fi chip. Commands on them fail |

The LED is connected to the Wi-Fi chip, not to GP25 as on the Pico without Wi-Fi.

### I2C pins

Only these pairs work, always as SDA, SCL:

| Bus | SDA, SCL |
|---|---|
| 0 | 0, 1 · 4, 5 · 8, 9 · 12, 13 · 16, 17 · 20, 21 |
| 1 | 2, 3 · 6, 7 · 10, 11 · 14, 15 · 18, 19 · 26, 27 |

`Pico.i2c(...)` from `@devicesdk/core/devices/pico` accepts only these pairs, so your editor shows a wrong one.

### SPI pins

| Bus | CLK | MOSI (TX) | MISO (RX) |
|---|---|---|---|
| 0 | 2, 6, 18, 22 | 3, 7, 19 | 0, 4, 16, 20 |
| 1 | 10, 14, 26 | 11, 15, 27 | 8, 12, 28 |

CS can be any free pin. The firmware does not check the pins of SPI and UART: with a wrong one, nothing arrives.

### UART pins

| Port | TX | RX |
|---|---|---|
| 0 | 0, 12, 16, 28 | 1, 13, 17 |
| 1 | 4, 8, 20 | 5, 9, 21 |

## Feature support

- GPIO output, input, input monitoring and buttons
- PWM and servos on any free GPIO
- Analog input on GP26, GP27 and GP28
- I2C, SPI and UART, two of each
- OLED displays with an SSD1306 or SH1106 controller
- WS2812 LED strips, up to 256 LEDs
- DS18B20, DHT11 and DHT22 sensors
- Pulse counters and encoders, up to 8
- Fail-safe outputs, up to 16
- [Local rules](/guides/local-rules/), up to 16
- [Offline readings](/guides/offline-readings/), up to 8
- Chip temperature, watchdog and reboot
- [Wi-Fi setup from a phone](/guides/wifi-setup/) and [firmware updates over the network](/guides/updating-firmware/)

It does not have deep sleep.

## Limits

- **PWM pairs.** The two pins of a pair (0 and 1, 2 and 3, and so on) share one frequency. Their duty cycles are independent.
- **Input monitoring.** The board looks at the pins every 5 ms and ignores changes shorter than 10 ms. Use a [counter](/concepts/device-api/#counters) for those.
- **Watchdog.** The timeout is between 5 and 8 seconds: a lower value becomes 5 s, one from 8 to 10 s becomes 8 s, and a higher one fails. It stays on until the board restarts.
- **I2C speed.** From 1 kHz to 1 MHz, 100 kHz by default.

## Flashing

1. Hold the BOOTSEL button while you plug in the USB cable. A drive named `RPI-RP2` appears.
2. Run the command with the name of the device in `devicesdk.ts`:

```bash
devicesdk flash my-device
```

The LED blinks three times when the board reaches your server. See [`devicesdk flash`](/cli/flash/#pico-flashing-process) for problems.

## Power

Power it with 5 V over USB, or with 1.8 to 5.5 V on the VSYS pin. Take the power of sensors from the 3V3 pin. Give LED strips, servos and relays their own supply, with GND connected to the board.

## Next steps

- [Read a BME280 sensor](/recipes/read-bme280/) - a first sensor with wiring and code.
- [Toggle an LED with a button](/recipes/button-toggles-led/) - inputs and outputs.
