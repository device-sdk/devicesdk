---
title: Glossary
description: Short definitions of the DeviceSDK terms (server, project, device script, entity, KV, version, scope, OTA) and of the hardware terms (GPIO, ADC, I2C, SPI, UART, PWM).
sidebar:
  order: 999
---

The words that these pages use, in two groups. Each one links to the page that explains it.

## DeviceSDK terms

| Term | Meaning |
|---|---|
| **Alert** | A message to a webhook or ntfy when a device goes offline, its script fails or a value crosses a limit. [Alerts](/guides/alerts/) |
| **API token** | A key for programs that use your server: CI, scripts, AI agents. You create it on the **API Tokens** page of the dashboard, with the scopes it needs. [Authentication](/concepts/auth/) |
| **CA certificate** (`ca.pem`) | The file that proves a computer is talking to your server. The server creates it in `DATA_DIR/tls/`. The CLI and browsers must trust it; a flashed board already does. [TLS](/guides/self-hosting/#tls-with-a-pinned-ca) |
| **CLI** | The `devicesdk` command, from the npm package `@devicesdk/cli`. [CLI reference](/cli/) |
| **Cron** | A method call on a schedule, declared in the `crons` of a script. It runs on the server, even while the device is offline. [Cron scheduling](/concepts/cron-scheduling/) |
| **Dashboard** | The web page that your server shows at its own address, for example `https://devicesdk.local:8080`. |
| **`DATA_DIR`** | The folder with everything that the server stores: `/data` in Docker, `./data` outside it. |
| **Deploy** | To upload a device script and make it the running one. Each deploy creates a version. |
| **Device** | One board, or its record on the server. A device belongs to a project and has a slug such as `temp-sensor`. |
| **Device ID** | The slug of a device in commands and in `devicesdk.ts`. In API paths too. [Identifiers](/concepts/identifiers/) |
| **Device script** | Your TypeScript class. It runs **on the server**, not on the board, and sends commands to the board. [Entrypoints](/concepts/entrypoints/) |
| **Device token** | The secret that a board uses to connect. Flashing writes it to the board. |
| **`devicesdk.ts`** | The file that describes a project: its devices, their boards, scripts and Wi-Fi. |
| **Entity** | A named value of a device, such as `temperature`. A script reports it with `emitState`; Home Assistant can show it. [Emit state](/concepts/emit-state/) |
| **Entrypoint** | The exported class that the server starts for a device. It extends `DeviceEntrypoint`. |
| **Firmware** | The program on the board. It is the same for everybody: it connects to your server and does what the script asks. You flash it once and rarely change it. |
| **Flash** | To write the firmware to a board over USB, with its Wi-Fi, server address and token. [Flash](/cli/flash/) |
| **KV** | Key-value storage of a device on the server. It keeps values between restarts of the script. [KV](/concepts/kv-inspector/) |
| **MCP** | The protocol that lets AI agents use your server through tools, at `/mcp`. [MCP server](/mcp/) |
| **OTA** | A firmware update over Wi-Fi. It works on ESP32 boards with 8 MB of flash. [Updating firmware](/guides/updating-firmware/) |
| **Project** | A group of devices that can call each other and share environment variables. |
| **RPC** | A call from the script of one device to a method of another, through `this.env.DEVICES`. [Inter-device communication](/guides/inter-device-communication/) |
| **Scope** | What a token may do: `read`, `write`, `hardware` or `admin`. [Authentication](/concepts/auth/) |
| **Simulator** | `devicesdk dev`: your script runs on your computer against a virtual board. [Dev](/cli/dev/) |
| **Slug** | The short name of a project or device in URLs and commands: up to 36 lowercase letters, digits and `-`, starting with a letter. [Identifiers](/concepts/identifiers/) |
| **Version** | One deployed copy of a script. It never changes, so you can go back to it. [Versioning](/concepts/versioning/) |
| **Webhook** | A signed URL that runs a method of a script when another service calls it. [Actions and webhooks](/guides/actions/) |

## Hardware terms

| Term | Meaning |
|---|---|
| **ADC** | Reads a voltage as a number. It is how you read analog sensors. |
| **BOOTSEL** | A button of the Pico. Hold it while you plug in the USB cable, and the board appears as a disk to flash. |
| **ESP32, ESP32-C3, ESP32-C61** | Boards with Wi-Fi from Espressif. [Hardware](/hardware/) |
| **GPIO** | A pin that a script can set high or low, or read. Scripts use the GPIO number, not the position on the board. |
| **I2C** | A bus of two wires (SDA, SCL) for sensors and small displays. Each part has an address. [Using I2C](/guides/using-i2c/) |
| **Microcontroller** | The small computer on a board. |
| **1-Wire** | A bus of one data wire, used by the DS18B20 temperature probe. |
| **Pico W, Pico 2 W** | Boards with Wi-Fi from Raspberry Pi. [Hardware](/hardware/) |
| **Pull-up, pull-down** | A resistor that gives a pin a value while nothing drives it. A button needs one. |
| **PWM** | Switches a pin on and off quickly, to dim an LED or control a motor or servo. |
| **SPI** | A fast bus of three or four wires, for displays and memory. [Using SPI](/guides/using-spi/) |
| **UART** | A serial link of two wires (TX, RX). [Using UART](/guides/using-uart/) |
| **Watchdog** | A timer that restarts the board if nothing resets it in time. |
| **WS2812, NeoPixel** | LEDs in a chain, each with its own colour. [Addressable LEDs](/guides/addressable-leds/) |
