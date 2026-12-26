---
title: How do I post sensor readings to a Discord webhook?
description: Read the chip temperature every 5 minutes and send it to a Discord webhook with fetch, with the address in an environment variable and error handling.
sidebar:
  order: 70
---

What is a webhook? It is a web address that does something when a program sends data to it. A Discord webhook posts a message in a channel. This device sends the temperature of its chip to one every 5 minutes. Slack, ntfy and your own server work the same way.

## Wiring

None: the script reads the sensor inside the chip of a Pico W.

## Get a webhook address

In Discord, open the settings of the channel, then **Integrations → Webhooks → New Webhook → Copy Webhook URL**.

Anyone with this address can post in your channel, so do not write it in the script. Store it as an [environment variable](/concepts/env-vars/) of the project, as in [Deploy](#deploy) below.

## `devicesdk.ts`

```typescript
import { defineConfig } from "@devicesdk/cli";

export default defineConfig({
  projectId: "temp-to-discord",
  devices: {
    main: {
      className: "TempToDiscord",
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

export class TempToDiscord extends DeviceEntrypoint {
  crons = { report: "*/5 * * * *" }; // every 5 minutes

  async onCron() {
    const reading = await this.env.DEVICE.getTemperature();
    if (reading.type !== "temperature_result") return;
    await this.post(`Temperature: ${reading.payload.celsius.toFixed(1)} °C`);
  }

  private async post(content: string) {
    const url = await this.env.VARS.get("DISCORD_WEBHOOK_URL");
    if (!url) {
      console.error("Set DISCORD_WEBHOOK_URL with devicesdk env set.");
      return;
    }
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) console.log("Sent:", content);
      else console.error(`Discord answered ${response.status}.`);
    } catch (error) {
      // No network, or no answer in 10 seconds.
      console.error(`Could not reach Discord: ${error}`);
    }
  }
}
```

## Deploy

```bash
devicesdk env set DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/YOUR_WEBHOOK"
devicesdk deploy
devicesdk flash main   # only the first time, with the board on USB
devicesdk logs --tail
```

Within 5 minutes, a message such as `Temperature: 27.4 °C` appears in the channel.

You can change the address later with `devicesdk env set`; the script reads it each time, so you don't need to deploy again.

## Other services

Only the `body` changes:

| Service | `body` |
|---|---|
| Discord | `JSON.stringify({ content })` |
| Slack | `JSON.stringify({ text: content })` |
| ntfy | `content` |

## Next steps

- [Daily summary](/recipes/daily-cron-summary/) - one message a day instead of one for each reading.
- [Read a BME280 sensor](/recipes/read-bme280/) - the temperature of the room instead of the chip.
- [Alerts](/guides/alerts/) - messages about offline devices, errors and values, without code.
