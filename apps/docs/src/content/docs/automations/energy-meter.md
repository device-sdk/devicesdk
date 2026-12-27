---
title: Energy meter
description: "Reads the power and the energy of an electricity meter with a pulse output. Parts, wiring for each board and the script."
sidebar:
  order: 19
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Reads the power and the energy of an electricity meter with a pulse output.

Many meters give 1000 pulses per kWh. The board counts them by itself, so none is lost while the server is away. Check the number on your meter.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- Electricity meter with an S0 pulse output

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Meter, S0+ | 2 | 2 | 18 | 2 | 5 | 5 |

- Meter: S0- to GND. The S0 output is separate from the mains. Never connect the board to anything else in the meter.

## Script

In the dashboard, open **Gallery** and choose **Energy meter**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const PULSE_PIN = 2;

const PULSES_PER_KWH = 1000; // printed on the meter

export class EnergyMeter extends DeviceEntrypoint {
  crons = { report: "* * * * *" }; // every minute

  async onDeviceConnect() {
    // The board counts by itself, so no pulse is lost.
    await this.env.DEVICE.configureCounter(PULSE_PIN, { debounceUs: 5000 });
  }

  async onCron() {
    const { count, elapsedMs } = await this.env.DEVICE.readCounter(PULSE_PIN, {
      reset: true,
    });
    const pulses = ((await this.env.DEVICE.kv.get<number>("pulses")) ?? 0) + count;
    await this.env.DEVICE.kv.put("pulses", pulses);
    const kwh = count / PULSES_PER_KWH;
    const hours = elapsedMs / 3_600_000;
    await this.env.DEVICE.emitState("power", Math.round((kwh / hours) * 1000));
    await this.env.DEVICE.emitState("energy", pulses / PULSES_PER_KWH);
  }
}
```

## Alerts

The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    "energy-meter": {
      main: "./src/devices/main.ts",
      className: "EnergyMeter",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "High power",
          entity_id: "power",
          condition: "above",
          value: 5000,
          for_seconds: 600, // 10 minutes
        },
      ],
    },
  },
});
```

To get the message on your phone, [set up alerts](/guides/alerts/) once on the server.

## Next steps

- [All automations](/automations/)
- [Panel](/guides/panels/) - values and buttons on your phone
- [Home Assistant](/guides/home-assistant/) - use it in your other automations
