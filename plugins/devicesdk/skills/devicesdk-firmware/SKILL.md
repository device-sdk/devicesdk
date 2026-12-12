---
name: devicesdk-firmware
description: DeviceSDK firmware runs on Raspberry Pi Pico W and the ESP32 family. Devices open a WebSocket to the server the user self-hosts (ws://<server>:8080), receive commands, and stream status, log, and state events back. Flashing is normally one-time; script updates are delivered over the air.
---

## Connecting to the server

Firmware connects to the server the user runs. It selects **plain `ws://`** when the configured host contains an explicit port (for example `192.168.1.10:8080`, the typical self-hosted LAN case) and **`wss://` on 443** for a bare hostname. There is no managed cloud endpoint.

## Supported hardware

- **Raspberry Pi Pico W** - RP2040 dual Cortex-M0+, 264 KB RAM, 2 MB flash, Wi-Fi via CYW43439. HAL for GPIO, PWM, ADC, I2C, SPI, UART. Virtual pin `99` is the onboard LED.
- **ESP32 family** - built with ESP-IDF 5.5.x. Same HAL plus addressable-LED support (WS2812). Current pre-built targets: `esp32` (classic, bootloader at `0x1000`), `esp32c61` and `esp32c3` (RISC-V, bootloader at `0x0`). ESP32-C61 uses the SPI backend for WS2812; ESP32-C3 uses RMT. Onboard WS2812 is on GPIO 5 for ESP32-C61-DevKitC-1 and GPIO 8 for ESP32-C3-DevKitM-1.

## Flashing

**Pico** (device in BOOTSEL mode; an `RPI-RP2` or `RP2350` volume mounts):

```bash
devicesdk flash my-pico
```

**ESP32** - build from source and pass the matching `--chip`:

```bash
cd firmware/esp32 && source ~/esp/esp-idf/export.sh
idf.py set-target esp32c3   # or esp32c61 / esp32
idf.py build
python -m esptool --chip esp32c3 -b 460800 \
  write_flash 0x0 build/bootloader/bootloader.bin \
              0x8000 build/partition_table/partition-table.bin \
              0x10000 build/devicesdk-client.bin
```

Firmware capability differences matter: a command such as OneWire or DHT sensor reads reaches a device only if that firmware announces support. Otherwise the server returns `command_not_supported` and the device may need reflashing.

## Hardware commands through an agent

After flashing, physical commands go through `devicesdk_send_command` (scope `hardware`) or `devicesdk inspect`. Disruptive commands require `confirm: true`; show the user the plan and wait for approval before confirming. Never assume a command worked without checking the response.

## Credentials

Wi-Fi SSID, password, and the device API token are embedded into the firmware image at flash time. Do not print or commit the generated image if it contains real credentials.

## See also

- Hardware compatibility matrix: <https://docs.devicesdk.com/hardware/>
- Troubleshooting: <https://docs.devicesdk.com/resources/troubleshooting/>
- Flashing reference: <https://docs.devicesdk.com/cli/flash/>
