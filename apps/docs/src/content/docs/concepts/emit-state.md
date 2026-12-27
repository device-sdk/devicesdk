---
title: Emit State
description: Publish values such as a temperature with this.env.DEVICE.emitState, so that the dashboard, Home Assistant, alerts and the API can use them - names, limits, history and automatic values.
sidebar:
  order: 4
---

`emitState` publishes a value of your device under a name:

```typescript
await this.env.DEVICE.emitState("temperature", 21.5);
```

The server keeps the last value and its history. You see what `emitState` published in the **State** page of the device, with [`devicesdk state`](/cli/state/), with the [API](#read-the-values), in [Home Assistant](#show-a-value-in-home-assistant) and in [alerts by value](/guides/alerts/#alerts-by-value), which can be in `devicesdk.ts` too.

Use `emitState` for readings and results. For text, use `console.log`. For data that only the script needs, use [KV](/concepts/device-api/#kv-state).

## Signature

```typescript
emitState(entityId: string, value: unknown): Promise<void>
```

- `entityId` is a name of up to 128 characters: lowercase letters, digits, `_`, `.` and `-`, starting with a letter or a digit. For Home Assistant, use only lowercase letters, digits and `_`, start with a letter, and stay within 64 characters.
- `value` is anything that JSON can hold. Charts and limits need a number.

## Example: soil moisture

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

export class Planter extends DeviceEntrypoint {
  crons = { measure: "*/10 * * * *" };

  async onCron() {
    const reading = await this.env.DEVICE.getPinState(26, "analog");
    if (reading.type !== "pin_state_update" || reading.payload.mode !== "analog") return;
    const percent = Math.round((reading.payload.value / 4095) * 100);
    await this.env.DEVICE.emitState("soil_moisture", percent);
  }
}
```

Pin 26 is an analog input of the Pico. For other boards, see [getPinState](/concepts/device-api/#getpinstate).

Check the result:

```bash
devicesdk state planter soil_moisture
```

## Show a value in Home Assistant

Declare the value in `devicesdk.ts`, with `source: "user"` and the same `entity_id`, and deploy:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "garden",
  devices: {
    planter: {
      main: "./src/devices/planter.ts",
      className: "Planter",
      deviceType: "pico-w",
      wifi: { ssid: "HomeNet", password: "my-wifi-password" },
      ha: {
        entities: [
          {
            entity_id: "soil_moisture",
            type: "sensor",
            name: "Soil moisture",
            unit: "%",
            source: "user",
          },
        ],
      },
    },
  },
});
```

The [Home Assistant guide](/guides/home-assistant/) has the other types, such as switches and numbers.

## Automatic values

The server publishes these by itself when the board sends them:

| Reading | Name | `source` in `devicesdk.ts` |
|---|---|---|
| An input that you [monitor](/concepts/device-api/#configuregpioinputmonitoring) changes | `gpio_pin_4` | `gpio_state_changed` |
| `getPinState(4, "digital")` | `gpio_pin_4` | `pin_state_update` |
| `getPinState(26, "analog")` | `gpio_pin_26_analog` | `pin_state_update` |
| `getTemperature()` | `temperature` | `temperature_result` |

They reach the dashboard and Home Assistant live, but have no saved history. To keep one, publish it with `emitState` under a name of your own.

## Read the values

- `GET /v1/projects/:projectId/devices/:deviceId/state` returns the last value of each name, in `states[]` with `entity_id`, `value`, `source` and `updated_at`.
- `GET /v1/projects/:projectId/devices/:deviceId/state/:entity` returns the history of one name, oldest first.

The history accepts these query parameters:

| Parameter | Meaning |
|---|---|
| `since`, `until` | Limits in time, in milliseconds since 1970 |
| `limit` | Rows to return, 1 to 2000, default 500. Without `since` they are the newest rows; with `since`, the first ones after it |
| `cursor` | `next_cursor` of the previous page |
| `downsample` | About how many points you want. The server returns real values, never averages |

To follow values as they change, use the [watch WebSocket](/guides/real-time-watch/). A program that connects gets the last values first, marked `replay: true`.

## Persistence and overhead

- The history keeps 7 days, and 10,000 values per device for all names together.
- At most one value per second and name is saved. The same value again is saved only once every 5 minutes.
- At most 256 names per device are saved, and values of up to 4 KB.

Values above these limits still reach whoever is watching at that moment, but they are not saved.
