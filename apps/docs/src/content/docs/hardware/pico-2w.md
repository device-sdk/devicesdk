---
title: Raspberry Pi Pico 2W
description: How the Pico 2 W (RP2350) differs from the Pico W in DeviceSDK - deviceType, memory, BOOTSEL drive name and flashing.
sidebar:
  order: 999
---

The Raspberry Pi Pico 2 W has the same pins and DeviceSDK features as the [Pico W](/hardware/pico-w/), with a faster chip and more memory. In `devicesdk.ts` its `deviceType` is `"pico2-w"`.

## Specs

| | |
|---|---|
| Chip | RP2350, two Arm Cortex-M33 cores at 150 MHz |
| Memory | 520 KB RAM, 4 MB flash |
| Wi-Fi | 2.4 GHz |
| Logic level | 3.3 V |
| Firmware updates | [Over the network](/guides/updating-firmware/) |

## Pin mapping

Everything on the Pico W page applies: [pins and reserved pins](/hardware/pico-w/#pin-mapping), [features](/hardware/pico-w/#feature-support) and [limits](/hardware/pico-w/#limits). The onboard LED is pin `99`.

## Move a script from a Pico W

The script does not change. The firmware does:

1. Change `deviceType` to `"pico2-w"` in `devicesdk.ts`.
2. Run `devicesdk deploy`.
3. Flash the new board, as below.

## Flashing

1. Hold the BOOTSEL button while you plug in the USB cable. A drive named `RP2350` appears.
2. Run the command with the name of the device in `devicesdk.ts`:

```bash
devicesdk flash my-device
```

The LED blinks three times when the board reaches your server. See [`devicesdk flash`](/cli/flash/#pico-flashing-process) for problems.
