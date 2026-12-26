---
title: How do I send a daily summary on a cron schedule?
description: Use two crons in one script - one samples every 15 minutes and adds to KV, the other posts the average, minimum and maximum to a webhook once a day.
sidebar:
  order: 40
---

This device reads a temperature every 15 minutes and sends one message a day with the average, the lowest and the highest. It uses two crons, which are schedules, in one script.

## Wiring

None: the script reads the temperature sensor inside the chip of a Pico W. It shows the temperature of the chip, a few degrees above that of the room.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "daily-summary",
  devices: {
    main: {
      className: "DailySummary",
      main: "./src/devices/main.ts",
      deviceType: "pico-w",
      wifi: { ssid: "YOUR_WIFI_SSID", password: "YOUR_WIFI_PASSWORD" },
    },
  },
});
```

## `src/devices/main.ts`

```typescript
import { DeviceEntrypoint } from "@devicesdk/core";

interface Totals {
  count: number;
  sum: number;
  min: number;
  max: number;
}

export class DailySummary extends DeviceEntrypoint {
  crons = {
    sample: "*/15 * * * *", // every 15 minutes
    summary: "CRON_TZ=Europe/London 0 8 * * *", // 08:00 in London
  };

  async onCron(name: string) {
    if (name === "sample") await this.sample();
    if (name === "summary") await this.sendSummary();
  }

  private async sample() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    const { celsius } = reading.payload;

    const totals = await this.env.DEVICE.kv.get<Totals>("totals");
    await this.env.DEVICE.kv.put<Totals>("totals", {
      count: (totals?.count ?? 0) + 1,
      sum: (totals?.sum ?? 0) + celsius,
      min: Math.min(totals?.min ?? celsius, celsius),
      max: Math.max(totals?.max ?? celsius, celsius),
    });
  }

  private async sendSummary() {
    const totals = await this.env.DEVICE.kv.get<Totals>("totals");
    if (!totals) {
      console.log("No readings to report.");
      return;
    }
    const url = await this.env.VARS.get("SUMMARY_WEBHOOK_URL");
    if (!url) {
      console.error("Set SUMMARY_WEBHOOK_URL with devicesdk env set.");
      return;
    }

    const average = totals.sum / totals.count;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content:
          `${totals.count} readings: average ${average.toFixed(1)} °C, ` +
          `min ${totals.min.toFixed(1)}, max ${totals.max.toFixed(1)}`,
      }),
    });
    if (!response.ok) {
      console.error(`The webhook answered ${response.status}.`);
      return; // keep the readings for the next summary
    }
    await this.env.DEVICE.kv.delete("totals");
    console.log("Summary sent.");
  }
}
```

## Deploy

```bash
devicesdk env set SUMMARY_WEBHOOK_URL="https://discord.com/api/webhooks/YOUR_WEBHOOK"
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

The message has the format of a [Discord webhook](/recipes/post-discord-webhook/#get-a-webhook-address); for another service, change `body`. At 08:00 it looks like this:

```text
96 readings: average 24.3 °C, min 21.0, max 28.7
```

To see it sooner, change `sample` to `* * * * *` and `summary` to `*/5 * * * *` and deploy again.

## Good to know

- A cron without `CRON_TZ` is in UTC. See [time zones](/concepts/cron-scheduling/#time-zones).
- Crons run only while the board is connected. If it is offline at 08:00, that summary is skipped, and the next one includes both days.
- The totals are in [KV](/concepts/device-api/#kv-state), so a restart or a deploy does not lose them.

## Next steps

- [Read a BME280 sensor](/recipes/read-bme280/) - replace the chip temperature with a real one.
- [Alerts](/guides/alerts/) - a message when a value is too high or a device goes offline, without code.
