---
title: How do I surface a sensor as a Home Assistant entity?
description: Declare a sensor under ha.entities in devicesdk.ts, publish its value with emitState and see it in Home Assistant, without MQTT.
sidebar:
  order: 80
---

Declare a value in `devicesdk.ts`, publish it from the script with `emitState`, and it appears in Home Assistant as a sensor. This recipe uses the temperature of the chip; any other value works the same way.

## Before you start

[Install the DeviceSDK integration](/guides/home-assistant/#installation) in Home Assistant and [connect it to your server](/guides/home-assistant/#connect-to-your-server). You do this once for all devices.

## Wiring

None: the script reads the sensor inside the chip of a Pico W.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "ha-thermometer",
  devices: {
    main: {
      className: "Thermometer",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
      ha: {
        entities: [
          {
            entity_id: "chip_temperature",
            type: "sensor",
            name: "Chip temperature",
            unit: "°C",
            device_class: "temperature",
            source: "user", // the value comes from emitState
          },
        ],
      },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Thermometer extends DeviceEntrypoint {
  crons = { sample: "* * * * *" }; // every minute

  async onCron() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    await this.env.DEVICE.emitState("chip_temperature", reading.payload.celsius);
  }
}
```

The first argument of `emitState` must be the `entity_id` of `devicesdk.ts`.

## Deploy

```bash
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
```

`devicesdk deploy` also sends the entities to the server. In Home Assistant, open **Settings → Devices & services → DeviceSDK**. Within a minute the device has a **Chip temperature** sensor, and a minute later at most it has a value.

## Other entities

Add more objects to `entities`. A door contact between GP20 and GND, for example:

```typescript
{
  entity_id: "door",
  type: "binary_sensor",
  name: "Door",
  device_class: "door",
  source: "gpio_state_changed", // follows the pin, without emitState
  pin: 20,
  state_map: { high: "on", low: "off" }, // open: high, closed: low
}
```

For this one the script must watch the pin, in `onDeviceConnect`:

```typescript
await this.env.DEVICE.configureGpioInputMonitoring(20, true, "up");
```

A relay, a dimmer, an LED strip and a setting such as a target temperature work too. See [Supported entity types](/guides/home-assistant/#supported-entity-types).

## Problems

- **The sensor is missing.** Check that `devicesdk deploy` printed the number of entities, and wait a minute.
- **The sensor is *unknown*.** The script did not publish a value yet, or the `entity_id` is different in the two files.

## Next steps

- [Home Assistant integration](/guides/home-assistant/) - all entity types, and calling your script from automations.
- [Emit state](/concepts/emit-state/) - how values are stored.
