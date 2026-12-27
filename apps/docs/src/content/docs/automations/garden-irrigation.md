---
title: Garden irrigation
description: "Waters the garden every morning, unless it rains today. Parts, wiring for each board and the script."
sidebar:
  order: 13
---

<!-- Generated from examples/gallery by apps/server/scripts/build-gallery-docs.ts. -->

Waters the garden every morning, unless it rains today.

It opens the valve at 6:00 in your time zone and closes it after ten minutes. With your position in the variables, it asks open-meteo.com for the rain of the day. Without them, it always waters.

**Boards:** [Pico W](/hardware/pico-w/), [Pico 2 W](/hardware/pico-2w/), [ESP32](/hardware/esp32/), [ESP32-C61](/hardware/esp32-c61/), [ESP32-C3](/hardware/esp32-c3/), [ESP32-S3](/hardware/esp32-s3/).

## Parts

- A supported board
- 12 V or 24 V solenoid valve and its power supply
- Relay module (3.3 V input)

## Wiring

The numbers are GPIO numbers. Turn the power off before you change a wire.

| Connect | Pico W | Pico 2 W | ESP32 | ESP32-C61 | ESP32-C3 | ESP32-S3 |
| --- | --- | --- | --- | --- | --- | --- |
| Relay module, IN | 2 | 2 | 18 | 2 | 5 | 5 |

- Relay module: VCC to 5V (VBUS on a Pico), GND to GND. Use one that switches at 3.3 V.
- Valve: to its power supply, through the relay. Use a valve that is closed without power.

## Script

In the dashboard, open **Gallery** and choose **Garden irrigation**. It puts in the pins of your board and your time zone. With the [CLI](/automations/#with-the-cli), copy this and change the pins to those of your board:

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

const VALVE_PIN = 2;

const TIME_ZONE = "UTC"; // for example "Europe/Lisbon"
const MINUTES = 10;
const SKIP_ABOVE_MM = 3; // rain of today

export class GardenIrrigation extends DeviceEntrypoint {
  crons = {
    everyMinute: "* * * * *",
    water: `CRON_TZ=${TIME_ZONE} 0 6 * * *`, // every day at 6:00
  };
  private minutesLeft = 0;

  async onDeviceConnect() {
    // Without the server, the board closes the valve after a minute.
    await this.env.DEVICE.configureFailsafe(60_000, { [VALVE_PIN]: "low" });
    await this.setValve(false);
  }

  async onCron(name: string) {
    if (name === "water") {
      const rain = await this.rainToday();
      if (rain > SKIP_ABOVE_MM) console.log(`No watering: ${rain} mm of rain`);
      else await this.setValve(true);
    } else if (this.minutesLeft > 0) {
      this.minutesLeft--;
      if (this.minutesLeft === 0) await this.setValve(false);
    }
  }

  /** An open valve closes by itself after MINUTES. */
  async setValve(open: boolean) {
    this.minutesLeft = open ? MINUTES : 0;
    await this.env.DEVICE.setGpioState(VALVE_PIN, open ? "high" : "low");
    await this.env.DEVICE.emitState("valve", open);
  }

  /** Millimetres from open-meteo.com, or 0 when it is not known. */
  private async rainToday() {
    const latitude = await this.env.VARS.get("LATITUDE");
    const longitude = await this.env.VARS.get("LONGITUDE");
    if (!latitude || !longitude) return 0;
    try {
      const response = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&daily=precipitation_sum&forecast_days=1&timezone=auto`,
        { signal: AbortSignal.timeout(4000) },
      );
      const forecast = (await response.json()) as {
        daily?: { precipitation_sum?: number[] };
      };
      return forecast.daily?.precipitation_sum?.[0] ?? 0;
    } catch (error) {
      console.warn(`Weather: ${error}`);
      return 0;
    }
  }
}
```

## Variables

Set them on the **Environment Variables** page of the project:

- `LATITUDE`: Your position, for the rain forecast, for example `38.72`.
- `LONGITUDE`: Your position, for the rain forecast, for example `-9.14`.

## Alerts

The gallery adds the alert to the **Alerts** page of the device. With the CLI, put it in `devicesdk.ts`, and `devicesdk deploy` sends it with the script:

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "home",
  devices: {
    "garden-irrigation": {
      main: "./src/devices/main.ts",
      className: "GardenIrrigation",
      deviceType: "pico-w",
      wifi: { ssid: "MyNetwork", password: "my-password" },
      alerts: [
        {
          name: "The valve is open for too long",
          entity_id: "valve",
          condition: "equals",
          value: true,
          for_seconds: 1800, // 30 minutes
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
