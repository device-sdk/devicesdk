---
title: How do I surface a sensor as a Home Assistant entity?
description: Declare HA entities in devicesdk.ts, push values with emitState, consume via the HA integration
sidebar:
  order: 80
---


DeviceSDK publishes state directly into Home Assistant, without an MQTT broker. Declare the entities in `devicesdk.ts`, emit values with `this.env.DEVICE.emitState`, and connect the [Home Assistant integration](/guides/home-assistant/) to your server.

This recipe shows the Pico's onboard temperature as a `sensor`.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "ha-thermometer",
  devices: {
    thermometer: {
      className: "Thermometer",
      main: "./src/devices/thermometer.ts",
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
            source: "user", // values come from emitState; firmware doesn't know about this entity
          },
        ],
      },
    },
  },
});
```

## `src/devices/thermometer.ts`

```typescript
import { DeviceEntrypoint, type DeviceResponse } from "@devicesdk/core";

export class Thermometer extends DeviceEntrypoint {
  crons = { sample: "*/1 * * * *" };

  async onCron() {
    await this.env.DEVICE.getTemperature();
  }

  async onMessage(message: DeviceResponse) {
    if (message.type !== "temperature_result") return;
    await this.env.DEVICE.emitState("chip_temperature", message.payload.celsius);
  }
}
```

## Wire up Home Assistant

1. [Install the integration and connect it to your server](/guides/home-assistant/#installation), once per Home Assistant.
2. Run `devicesdk deploy`. Within a minute, the device appears under *Settings → Devices & services → DeviceSDK* with a *Chip temperature* sensor.

## What this demonstrates

- The `ha.entities` array in `devicesdk.ts` declares HA-side metadata (entity_id, type, unit, device_class). DeviceSDK uploads it on `deploy`.
- `emitState(entity_id, value)` pushes the value to anyone watching - the HA integration, the dashboard, anything subscribed to the device's watch WebSocket.
- The `source: "user"` flag tells the runtime that values come from your script (rather than being auto-derived from a firmware event like `gpio_state_changed`). For GPIO-backed entities, you'd use `source: "gpio_state_changed"` and add a `pin` field - no `emitState` call needed.

## Going further

- Add a `binary_sensor` for a wired door reed switch - `source: "gpio_state_changed"`, `pin: 20`, `state_map: { high: "off", low: "on" }`.
- Add a `light` entity for a WS2812 strip - `source: "user"`, `light_type: "ws2812"`, `pin: 2`, `num_leds: 30`.
- See the [Home Assistant guide](/guides/home-assistant/) for the full entity schema.
