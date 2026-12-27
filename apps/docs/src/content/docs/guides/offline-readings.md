---
title: Readings without the server
description: Use setOfflineReadings so that the board reads its sensors by itself while the server or the Wi-Fi is down, keeps them in flash, and fills the gap in the charts later.
sidebar:
  order: 6
---

Your script runs on the server, so it cannot read a sensor while the server or the Wi-Fi is down, and the chart has a gap. With offline readings, the board reads its sensors by itself during that time. It keeps the values in its flash memory, also after a power cut, and sends them when the server is back.

Offline readings need firmware 1.1.0, on any board.

## A thermometer without gaps

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const SENSOR = 4;

export class Thermometer extends DeviceEntrypoint {
  crons = { read: "*/5 * * * *" };

  async onDeviceConnect() {
    // Every 300 seconds, only while there is no server
    await this.env.DEVICE.setOfflineReadings(300, {
      temperature: { read: "ds18b20", pin: SENSOR },
    });
  }

  async onCron() {
    const reply = await this.env.DEVICE.onewireReadTemperature(SENSOR);
    if (reply.type === "onewire_temp_result") {
      await this.env.DEVICE.emitState("temperature", reply.payload.celsius);
    }
  }
}
```

With the server, the script reads the sensor and calls `emitState`. Without it, the board does the same job. Both use the name `temperature`, so they are one line in the [Panel](/guides/panels/), in the state history and in the API.

## What the board can read

The name of each reading has up to 32 characters. `read` is one of these:

| `read` | Value | Other fields |
|---|---|---|
| `"ds18b20"` | °C | `pin`, and `rom` when there are more sensors on the pin |
| `"dht_celsius"`, `"dht_humidity"` | °C or % | `pin`, `model`: `"dht11"` or `"dht22"` |
| `"analog"` | 0 to 4095 | `pin` |
| `"digital"` | 0 or 1 | `pin` |
| `"counter"` | Pulses since the start | `pin` of a [counter](/concepts/device-api/#counters) |
| `"chip_temperature"` | °C | None |

`scale` and `offset` change the value before the board saves it, to `reading * scale + offset`:

```typescript
await this.env.DEVICE.setOfflineReadings(600, {
  // Percent in place of 0 to 4095
  soil: { read: "analog", pin: 3, scale: 100 / 4095 },
  // Fahrenheit
  room: { read: "dht_celsius", pin: 5, model: "dht22", scale: 1.8, offset: 32 },
});
```

## How long it lasts

The board has room for about 3700 values, for example 2 weeks of one sensor every 5 minutes. When it is full, the oldest ones make room. The server keeps the history of [7 days](/concepts/emit-state/), so it ignores readings that are older.

## Good to know

- Up to 8 readings, each 1 to 86,400 seconds. Each call replaces all of them, and `{}` removes them.
- The readings belong to the script: when a version that does not call `setOfflineReadings` connects, the board stops them.
- They go to the state history, not to `onMessage`. They do not start [alerts](/guides/alerts/).
- The time of each reading is right, also after a power cut: the board corrects its clock when the server is back. Only when the power fails twice before that, the readings between the two cuts can be too early.
- A counter starts again when the board restarts, and your script must configure it, so it has no readings after a power cut without a server.
- I2C sensors are not possible: their drivers run in your script.
- A new flash over USB deletes the readings that were not sent yet. An update over the network keeps them.

## Next steps

- [Rules without the server](/guides/local-rules/) - switch outputs on the board itself.
- [Entity state](/concepts/emit-state/) - the history and where it appears.
