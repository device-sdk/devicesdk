---
title: Guides
description: All DeviceSDK guides by topic - running the server, updating devices, sensors and displays, automation and alerts, Home Assistant, testing and AI agents.
sidebar:
  order: 0
---

Each guide covers one job from start to end. If you do not have a server and a device yet, start with the [Quickstart](/quickstart/) and [Your First Device](/first-device/).

## Run the server

- **[Self-hosting](/guides/self-hosting/)** Install with Docker Compose, all settings, HTTPS, reverse proxy, backups and updates.
- **[Security](/guides/security/)** Accounts, tokens, what a script can do, and a checklist.
- **[Alerts](/guides/alerts/)** A notification when a device goes offline, a script fails or a value crosses a limit.
- **[Prometheus metrics](/guides/prometheus-metrics/)** Collect the numbers of the server with Prometheus.

## Look after your devices

- **[Changing a device's Wi-Fi](/guides/wifi-setup/)** New Wi-Fi settings from a phone, without a cable.
- **[MQTT](/guides/mqtt/)** Boards that connect with MQTT, and hardware with your own firmware.
- **[Updating firmware](/guides/updating-firmware/)** One device or all of them, over the network.
- **[OTA signing and trust keys](/guides/ota-signing/)** How firmware updates are signed and verified.
- **[Sharing a project](/guides/sharing/)** Let other accounts view or edit it.
- **[Panel](/guides/panels/)** Values, charts and controls of several devices on one page.
- **[Rules without the server](/guides/local-rules/)** Buttons and sensors that work while the server is down.
- **[Readings without the server](/guides/offline-readings/)** Sensor charts without gaps.
- **[Running on a battery](/guides/battery/)** Deep sleep between readings on an ESP32.

## Write and test scripts

- **[Editing scripts in the dashboard](/guides/script-editor/)** Write and deploy from the browser.
- **[Testing without hardware](/guides/testing/)** Run a script against a simulated board.
- **[Calls between devices](/guides/inter-device-communication/)** One device runs a method of another.
- **[Actions and webhooks](/guides/actions/)** Run a script method over HTTP, from the CLI or from another service.

## Connect hardware

- **[Using I2C](/guides/using-i2c/)** Sensors and small displays on two wires.
- **[Using SPI](/guides/using-spi/)** Fast displays, memory cards and sensors.
- **[Using UART](/guides/using-uart/)** GPS modules, card readers and other serial devices.
- **[Modbus over RS485](/guides/modbus/)** Energy meters, industrial sensors and relay boards.
- **[Addressable LEDs](/guides/addressable-leds/)** WS2812 and NeoPixel strips.
- **[Nextion displays](/guides/using-nextion/)** Touch panels with their own screen design.

## Connect other software

- **[Home Assistant](/guides/home-assistant/)** Your devices as sensors, switches, lights and numbers.
- **[Real-time watch WebSocket](/guides/real-time-watch/)** Status, logs and values of a device as they happen.
- **[Agent evaluations](/guides/agent-evals/)** Test how well an AI agent works with the MCP server and the CLI.
