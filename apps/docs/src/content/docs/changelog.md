---
title: Changelog
description: What changes in the next DeviceSDK release and what each past release brought, newest first. Look here when a feature in these pages is missing on your server.
sidebar:
  order: 10
---

These pages describe the newest code, so they can mention features that your server does not have yet. Everything under **Next release**, when that section is here, is not in the published Docker image, npm packages or firmware. An AI agent that is connected to your server can search the documentation of exactly your version with the [MCP](/mcp/) tool `devicesdk_docs_search`.

## December 31, 2026: server 1.1, CLI 1.1, core 2.1, firmware 1.1

Update the server first, then the boards: [updating the firmware](/guides/updating-firmware/).

### Dashboard

- A new look: a side menu with a page for each part of a project or device, light and dark themes, and a layout for phones.
- [Flash a board from the browser](/cli/flash/#flash-from-the-dashboard), without the CLI.
- A [script editor](/guides/script-editor/) that checks the types as you write.
- [Update the firmware](/guides/updating-firmware/) of one device or of a whole project.
- A [Panel](/guides/panels/) for each project: live values, charts, switches and sliders of several devices on one page.
- [Share a project](/guides/sharing/) with other accounts of the server, to view or to edit.
- A [gallery of automations](/automations/): thermostat, irrigation, garage door, alarms and more, with the wiring for your board. One click installs the script, its alerts and its panel cards. Some join [several boards](/automations/#several-boards), such as a wireless light switch.
- A **Control** page to run the methods of a script, manage its webhooks and send commands.

### Server

- [Alerts](/guides/alerts/) to a webhook or ntfy when a device goes offline, a script fails or a value crosses a limit. Alerts by value can be [in `devicesdk.ts`](/guides/alerts/#alerts-in-code), and each deploy applies them.
- [Encrypted backups](/guides/self-hosting/#backup-and-restore) every day, with a copy to another folder or to S3. Only the oldest account of the server can create, list and download backups.
- Each script runs in its own thread: one that blocks or crashes does not stop the others.
- When a new script version fails in its first minute, the server [goes back to the last one that worked](/concepts/versioning/#automatic).
- [Actions and webhooks](/guides/actions/): run a method of a script over HTTP, with `devicesdk call` or from another service.
- [MQTT](/guides/mqtt/): boards can connect with MQTT over TLS in place of a WebSocket, and so can hardware with your own firmware.
- MCP tools for almost everything that the dashboard and the API can do.

### Scripts

- [Modbus](/guides/modbus/): read energy meters and industrial sensors over RS485.
- [Crons in your time zone](/concepts/cron-scheduling/) with `CRON_TZ=Europe/Lisbon 0 8 * * *`.
- [Drivers for I2C sensors](/guides/using-i2c/): BME280, BMP280, SHT3x, BH1750, ADS1115 and INA219.
- [Fail-safe outputs](/concepts/device-api/#fail-safe-outputs): the board switches an output off by itself when it loses the server.
- [Local rules](/guides/local-rules/): a button or a sensor switches an output on the board itself, also without the server and after a power cut.
- [Offline readings](/guides/offline-readings/): the board reads its sensors by itself while it has no server, and fills the gap in the charts later.
- [Buttons](/concepts/device-api/#configurebutton): clicks, double clicks and long presses. Watched inputs react faster and ignore the noise of the contacts.
- [Serial ports](/guides/using-uart/#listen-to-a-port) that send each line to the script when it arrives, for GPS modules, card readers and [touches on a Nextion](/guides/using-nextion/#touch).
- [Servos](/concepts/device-api/#servo), and [counters](/concepts/device-api/#counters) for flow meters, energy meters and encoders.
- [Deep sleep](/guides/battery/) for an ESP32 on a battery.
- `SSD1306` turns off old pixels without `compress: false`, and [`NextionDisplay`](/guides/using-nextion/) sets colors and reads values.

### CLI

- `devicesdk login` finds servers with any name and port on your network.
- `devicesdk test` can check the calls to [other devices](/cli/test/#other-devices).

### Firmware

- Support for the [ESP32-S3](/hardware/esp32-s3/), tested in an emulator so far.
- Commands and events arrive in about 30 ms, in place of 100 to 400 ms, because the Wi-Fi radio stays on.
- The ESP32, the ESP32-C3, the Pico W and the Pico 2 W [update over the network](/guides/updating-firmware/) too, after one last flash over USB.
- [Change the Wi-Fi of a board from a phone](/guides/wifi-setup/). A board that loses its network for five minutes opens its own.
- A Pico 2 W can be flashed: server 1.0.0 refuses to prepare its firmware.
- A Pico connects again after the server or the router restarts. With firmware 1.0.0 it stays offline until you restart it.
- UART with even or odd parity, SPI on the ESP32-C61, and on the Pico `configureGpioInputMonitoring(pin, false)` stops the events of a pin.
- ESP32: pin `99` turns on the LED of the board, PWM works again (in 1.0.0 the pin stayed low), pins can have different PWM frequencies, there is much more free memory, and the board no longer restarts when the server is away for more than 30 seconds.

### Home Assistant

- A [custom integration](/guides/home-assistant/) with sensors, binary sensors, switches, lights and numbers.

## December 22, 2026: server 1.0, CLI 1.0, core 2.0, firmware 1.0

**Before you update:** boards now connect only with TLS and only to a server whose certificate authority they know. Flash every board again after you update the server.

- **HTTPS by default**, with a [certificate authority of your own server](/guides/self-hosting/#tls-with-a-pinned-ca). Plain HTTP needs an explicit setting.
- **Signed firmware updates over Wi-Fi** for [ESP32 boards with 8 MB of flash](/guides/ota-signing/).
- **`devicesdk test`** and the MCP tool `devicesdk_simulate` run a script [without a board](/guides/testing/).
- **`devicesdk rollback`** activates an earlier version of a script.
- **`devicesdk backup`** creates and checks a [backup of the server](/cli/backup/).
- **Token scopes:** `read`, `write`, `hardware` and `admin`. See [Authentication](/concepts/auth/).
- **Device tokens** belong to one device, so a lost board does not give access to your account.
- **State history:** `emitState` keeps the values of [7 days](/concepts/emit-state/).
- **Secret environment variables**, hidden in the API and in logs. See [Environment variables](/concepts/env-vars/).
- **Prometheus metrics** at [`/metrics`](/guides/prometheus-metrics/).
- **Script errors** show in the device log, in `devicesdk status` and in the dashboard.
- Every CLI command has `--json` with a [stable format](/cli/#machine-readable-output).

## June 2026: self-hosted and open source

- The hosted service ended. DeviceSDK is now one Docker image that you run yourself, under the AGPL-3.0 license, with local accounts and no telemetry.
- `devicesdk login` connects to your own server.

## May 2026

- MCP tools for AI agents. They are now [part of the server](/mcp/); the npm package `@devicesdk/mcp` is no longer needed.
- `devicesdk init` writes an `AGENTS.md` and the MCP configuration into new projects.
- [`llms.txt`](https://docs.devicesdk.com/llms.txt), [`llms-full.txt`](https://docs.devicesdk.com/llms-full.txt) and a Markdown copy of every page at `<page>/index.md`.
- Error codes with a link to the [error reference](/errors/).
- The first [recipes](/recipes/).
- The log stream over SSE (`GET /logs/stream`) was removed. Use the [watch WebSocket](/guides/real-time-watch/).

## April 2026

- [`emitState`](/concepts/emit-state/) reports values from a script, and the [watch WebSocket](/guides/real-time-watch/) streams state, logs and status.
- Entities for Home Assistant in `devicesdk.ts`.

## December 2025

- Private beta, with support for the Pico W and Pico 2 W.
