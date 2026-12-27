---
title: Cookbook
description: Complete DeviceSDK projects to copy, each with wiring, devicesdk.ts, one script and the result, for sensors, displays, LEDs, webhooks and Home Assistant.
sidebar:
  order: 0
---

Each recipe is a complete small project: wiring, configuration, one script, and what you should see. Copy it, then change it.

For something that is ready to install, such as a thermostat or an irrigation timer, see the gallery of [automations](/automations/).

## Sensors

- **[Read a BME280 sensor](/recipes/read-bme280/)** Temperature, humidity and pressure over I2C, every minute.
- **[Read DS18B20 probes and a DHT sensor](/recipes/ds18b20-probe/)** Several waterproof probes on one pin, and a cheap humidity sensor.

## Lights, buttons and displays

- **[Toggle an LED with a button](/recipes/button-toggles-led/)** React to a pin and remember the state.
- **[Drive a WS2812 strip](/recipes/ws2812-rainbow/)** A moving rainbow on an LED strip.
- **[Show live data on an OLED](/recipes/oled-live-data/)** Text on a small I2C display, updated every minute.

## Data and schedules

- **[Persist a counter](/recipes/persist-counter-kv/)** Keep a value across restarts and deploys.
- **[Send a daily summary](/recipes/daily-cron-summary/)** Collect readings all day and send one message.
- **[Post to a Discord webhook](/recipes/post-discord-webhook/)** Send a reading to a chat, with the address kept secret.

## Connect things

- **[Show a sensor in Home Assistant](/recipes/sensor-to-home-assistant/)** Declare an entity and publish its value.
- **[Make two devices talk](/recipes/two-devices-rpc/)** A sensor in one room controls a fan in another.
- **[Watch state and logs](/recipes/watch-device-logs/)** Follow a device live, from the terminal or your own program.

## Run a recipe

You need a running server and the CLI, logged in to it: see the [quickstart](/quickstart/). Then, in the folder of a project:

1. Copy `devicesdk.ts` and the script. Put in your Wi-Fi name and password.
2. Set `deviceType` to your board: `pico-w`, `pico2-w`, `esp32`, `esp32c3`, `esp32c61` or `esp32s3`. On an ESP32, also change the pins to ones that [your board](/hardware/) has.
3. Deploy the script:

   ```bash
   devicesdk deploy
   ```

4. Flash the board, once, with the name of the device in `devicesdk.ts`:

   ```bash
   devicesdk flash main
   ```

5. Watch what it does:

   ```bash
   devicesdk logs --tail
   ```

In a project with more than one device, add the project and the device: `devicesdk logs my-project my-device --tail`.

No board yet? [`devicesdk dev`](/cli/dev/) runs the script in a simulator.
