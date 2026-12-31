---
title: Automations
description: Gallery of ready-made automations for the home and the garden - lights, thermostat, irrigation, garage door, alarms, energy - with parts, wiring for each board and a tested script.
sidebar:
  order: 0
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Ready-made automations: choose one, connect the parts and install it from the dashboard. Each has a list of parts, the wiring for your board and a script that you can change.

## First steps

- **[Blink the onboard LED](/automations/blink/)** The first script for a new board. Nothing to connect.
- **[Chip temperature](/automations/chip-temperature/)** Reads the temperature sensor inside the chip and shows its history. Nothing to connect.

## Light

- **[Light switch](/automations/light-switch/)** A button on the wall and a switch on your phone control the same lamp. The button also works without the server.
- **[LED strip dimmer](/automations/led-dimmer/)** Switch and dim a one-color 12 V LED strip from the dashboard or Home Assistant.
- **[Motion light](/automations/motion-light/)** Turns a lamp on when somebody comes in and it is dark, and off a few minutes after the last movement.
- **[Wake-up light](/automations/wake-up-light/)** An LED strip that gets brighter for half an hour before you get up, like a sunrise.

## Climate

- **[Room climate](/automations/room-climate/)** Temperature, humidity and air pressure of a room, every minute, with a chart.
- **[Thermostat](/automations/thermostat/)** Keeps a room at the temperature that you choose on a slider.
- **[Bathroom fan](/automations/bathroom-fan/)** Starts the fan when the shower makes the air humid, and stops it when the air is dry again.
- **[CO2 monitor](/automations/co2-monitor/)** Measures the CO2 of a room and tells you when to open a window.
- **[Battery thermometer](/automations/battery-thermometer/)** A thermometer for the garden or the shed that runs on a battery.

## Garden and water

- **[Plant watering](/automations/plant-watering/)** Measures the soil and gives the plant a little water when it is dry.
- **[Garden irrigation](/automations/garden-irrigation/)** Waters the garden every morning, unless it rains today.
- **[Water tank](/automations/rain-tank/)** Fills a tank when it is empty and stops the pump when it is full. It works without the server.

## Doors and security

- **[Door left open](/automations/door-alert/)** Tells you when a door, window or fridge stays open for ten minutes.
- **[Garage door](/automations/garage-door/)** Open and close the garage from your phone. It closes by itself at 23:00.
- **[Motion alarm](/automations/motion-alarm/)** Sounds a siren and sends a message when something moves while you are away.
- **[Water leak](/automations/water-leak/)** Closes the water and sends a message when the floor gets wet.

## Energy and appliances

- **[Energy meter](/automations/energy-meter/)** Reads the power and the energy of an electricity meter with a pulse output.
- **[Laundry done](/automations/laundry-done/)** A message when the washing machine finishes. It feels the vibration, so any machine works.
- **[Freezer alarm](/automations/freezer-alarm/)** Warns you when the freezer gets too warm, before the food is lost.
- **[Pet feeder](/automations/pet-feeder/)** Gives your pet a portion of food twice a day, or when you press the button.

## Several boards

- **[Wireless light switch](/automations/wireless-switch/)** A button in any room that switches a lamp on another board, without a wire between them.
- **[Heater with a sensor in another room](/automations/room-heater/)** Switches a heater by the temperature that another board measures, at the place where you sit.
- **[More leak sensors](/automations/leak-sensor/)** A leak sensor under the sink or the washing machine that closes the valve on another board.
- **[Good night button](/automations/good-night/)** One button at the bed turns the light off and closes the garage.

## Install one from the dashboard

1. Open **Gallery** and choose an automation.
2. Click **Install**, and choose the project and the device. The device can be a new one.
3. Connect the parts as shown, and flash the board if it is new.

This deploys the script, with the pins of your board and your time zone. It also adds the alerts, the [Home Assistant](/guides/home-assistant/) entities and the cards of the [Panel](/guides/panels/). To change the automation later, open the **Script** page of the device.

Some automations need firmware 1.1.0: [update the board](/guides/updating-firmware/) first if it has an older one.

## With the CLI

Copy the script to a file of your [project](/quickstart/), for example `src/devices/main.ts`. Put the file, the name of the class and the [alerts](/guides/alerts/#alerts-in-code) of the page in `devicesdk.ts`, and run:

```bash
devicesdk deploy
```

All the scripts, each with a test, are in [examples/gallery](https://github.com/device-sdk/devicesdk/tree/main/examples/gallery).

## With an AI agent

With the [MCP server](/mcp/), ask for example: "install the thermostat of the gallery on my ESP32". The agent finds it with `devicesdk_list_examples` and `devicesdk_get_example`.

## Mains voltage

A relay that switches a lamp, a heater or a pump on 230 V or 120 V can kill you. Let an electrician do that part, or use a relay in a closed case that is made for it. Try everything first with a 12 V lamp.

## Related

- [Cookbook](/recipes/) - short recipes that show one feature each
- [Your first device](/first-device/) - start here if your board is new
